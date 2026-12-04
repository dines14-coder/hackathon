import request from "supertest";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import type { Express } from "express";
import { createApp, AppServices } from "../../app";
import { createLogger } from "../../logger";
import { HttpClient, ScanResultSummary } from "@premortem/connectors";
import { Db } from "../../repos";
import { createFakeDb } from "../helpers/fakeDb";
import { testConfig } from "../helpers/testConfig";
import { PipelineDefinitionDTO, ScanOutcome } from "@premortem/shared";

/**
 * Phase 2 stabilization (A1/A2/A3) orchestration tests:
 *  - dependency-driven dispatch (sequential, parallel, deferred)
 *  - failed/cancelled/unverifiable prerequisites block downstream (SKIPPED),
 *    with onFailure=CONTINUE opt-out
 *  - deterministic stage conditions
 *  - retries via onFailure=RETRY (re-dispatch after provider-confirmed failure)
 *  - stage timeouts (honest UNKNOWN — never fabricated success)
 *  - worker-restart safety: a claimed stage is never re-dispatched
 *  - webhook events never create duplicate executions (sourceEventId)
 */
createLogger("error");

const PASSWORD = "Passw0rd!Secure1";

/** Stateful GitHub Actions stub: one run per dispatched workflow. */
function githubActionsStub() {
  type WorkflowState = {
    workflowId: number;
    runId: number;
    status: string;
    conclusion: string | null;
    createdAt: Date;
  };
  const workflows = new Map<string, WorkflowState>();
  let nextRunId = 987;
  const calls: { url: string; method: string }[] = [];
  const wfOf = (workflowId: string): WorkflowState => {
    if (!workflows.has(workflowId)) {
      workflows.set(workflowId, {
        workflowId: Number(workflowId) || 12345,
        runId: nextRunId++,
        status: "queued",
        conclusion: null,
        createdAt: new Date(),
      });
    }
    return workflows.get(workflowId)!;
  };
  const runFor = (wf: WorkflowState) => ({
    id: wf.runId,
    workflow_id: wf.workflowId,
    name: "CI",
    status: wf.status,
    conclusion: wf.conclusion,
    head_branch: "main",
    head_sha: "abc123def456",
    created_at: wf.createdAt.toISOString(),
    updated_at: new Date().toISOString(),
    html_url: `https://github.com/hemas/payments/actions/runs/${wf.runId}`,
  });
  const client: HttpClient = {
    async request(url, opts) {
      const method = opts?.method ?? "GET";
      calls.push({ url, method });
      if (method === "POST" && url.includes("/dispatches")) {
        const match = url.match(/workflows\/(\d+)\/dispatches/);
        const wf = wfOf(match ? match[1] : "12345");
        // A dispatch creates a fresh run for the workflow.
        wf.status = "queued";
        wf.conclusion = null;
        wf.createdAt = new Date();
        return { status: 204, headers: {}, body: null };
      }
      if (method === "POST" && url.includes("/cancel")) {
        return { status: 202, headers: {}, body: {} };
      }
      const runMatch = url.match(/actions\/runs\/(\d+)$/);
      if (runMatch) {
        const runId = Number(runMatch[1]);
        const wf = [...workflows.values()].find((w) => w.runId === runId);
        return wf
          ? { status: 200, headers: {}, body: runFor(wf) }
          : { status: 404, headers: {}, body: { message: "Not Found" } };
      }
      if (url.includes("/actions/runs?")) {
        return { status: 200, headers: {}, body: { workflow_runs: [...workflows.values()].map(runFor) } };
      }
      if (url.includes("/branches")) {
        return { status: 200, headers: {}, body: [{ name: "main" }, { name: "develop" }] };
      }
      if (url.includes("/user")) {
        return { status: 200, headers: {}, body: { login: "octocat" } };
      }
      return { status: 404, headers: {}, body: { message: "Not Found" } };
    },
  };
  return {
    client,
    dispatchCount: () => calls.filter((c) => c.method === "POST" && c.url.includes("/dispatches")).length,
    setRun(status: string, conclusion: string | null, workflowId = "12345") {
      const wf = wfOf(workflowId);
      wf.status = status;
      wf.conclusion = conclusion;
    },
    /** Register a dispatched-but-unrecorded run (crash simulation). */
    seedRun(workflowId: string) {
      // Model the worst case: the dispatch reached the provider, which
      // created a brand-new run after the claim timestamp.
      workflows.delete(workflowId);
      wfOf(workflowId);
    },
  };
}

const checkoutStage = {
  id: "checkout",
  name: "Checkout source",
  type: "SCM_CHECKOUT" as const,
  provider: "github-scm",
  config: { repo: "hemas/payments" },
};

const buildStage = (extra: Record<string, unknown> = {}) => ({
  id: "build",
  name: "Build & test",
  type: "BUILD" as const,
  provider: "github-ci",
  config: { repo: "hemas/payments", workflowId: "12345" },
  ...extra,
});

describe("Pipeline orchestration (Phase 2 stabilization A1/A2/A3)", () => {
  let db: Db;
  let app: Express;
  let services: AppServices;
  let api: ReturnType<typeof request.agent>;
  let tenantId = "";
  let scmIntegrationId = "";
  let accessToken = "";
  const enqueued: { queue: string; data: Record<string, unknown> }[] = [];
  const stub = githubActionsStub();

  beforeAll(async () => {
    db = createFakeDb();
    const created = createApp({
      db,
      config: testConfig(),
      httpFactory: () => stub.client,
      enqueue: async (job) => {
        enqueued.push(job);
      },
    });
    app = created.app;
    services = created.services;
    api = request.agent(app);

    const res = await api
      .post("/api/v1/auth/register")
      .send({ name: "Admin User", email: "admin@orch.test", password: PASSWORD })
      .expect(201);
    accessToken = res.body.accessToken as string;
    tenantId = (res.body.tenants as { id: string }[])[0].id;

    const scm = await services.integrations.create(
      tenantId,
      {
        connectorId: "github-scm",
        name: "Hemas GitHub",
        config: { organization: "hemas" },
        credentials: { token: "ghp_test_token" },
      },
      { id: "u1", email: "admin@orch.test", role: "SUPER_ADMIN" },
    );
    scmIntegrationId = scm.id;
    await services.integrations.create(
      tenantId,
      {
        connectorId: "github-ci",
        name: "Hemas Actions",
        config: {},
        credentials: { token: "ghp_test_token" },
      },
      { id: "u1", email: "admin@orch.test", role: "SUPER_ADMIN" },
    );
  });

  const auth = () => ({ Authorization: `Bearer ${accessToken}` });

  const createAndPublish = async (
    name: string,
    definition: PipelineDefinitionDTO,
    triggers: { type: string; config?: Record<string, unknown> }[] = [{ type: "MANUAL" }],
  ): Promise<string> => {
    const created = await api
      .post("/api/v1/pipelines")
      .set(auth())
      .send({ name, definition, triggers })
      .expect(201);
    const id = created.body.id as string;
    await api.post(`/api/v1/pipelines/${id}/publish`).set(auth()).expect(200);
    return id;
  };

  const trigger = (pipelineId: string, body: Record<string, unknown>) =>
    api.post(`/api/v1/pipelines/${pipelineId}/executions`).set(auth()).send(body);

  const stage = (
    execution: { stageDetails: { stageId: string; status: string; error?: string }[] },
    id: string,
  ) => execution.stageDetails.find((d) => d.stageId === id)!;

  it("dispatches in dependency order and defers downstream stages until prerequisites complete", async () => {
    stub.setRun("in_progress", null);
    const id = await createAndPublish("Sequential pipeline", {
      stages: [
        checkoutStage,
        buildStage(),
        {
          ...buildStage(),
          id: "unit",
          name: "Unit tests",
          type: "UNIT_TEST",
          config: { repo: "hemas/payments", workflowId: "12346" },
        },
      ],
      connections: [
        { from: "checkout", to: "build" },
        { from: "build", to: "unit" },
      ],
    });

    const started = (await trigger(id, { ref: "main" }).expect(201)).body;
    expect(stage(started, "checkout").status).toBe("SUCCEEDED");
    expect(stage(started, "build").status).toBe("RUNNING");
    // unit depends on the still-running build — must wait, not run.
    expect(stage(started, "unit").status).toBe("PENDING");

    // Provider still running: unit stays PENDING.
    const mid = (await api.post(`/api/v1/executions/${started.id}/sync`).set(auth()).expect(200)).body;
    expect(stage(mid, "unit").status).toBe("PENDING");

    // Prerequisite completed: sync dispatches the deferred stage.
    stub.setRun("completed", "success");
    const afterBuild = (await api.post(`/api/v1/executions/${started.id}/sync`).set(auth()).expect(200)).body;
    expect(stage(afterBuild, "build").status).toBe("SUCCEEDED");
    expect(stage(afterBuild, "unit").status).toBe("RUNNING");
    expect(afterBuild.status).toBe("RUNNING");

    stub.setRun("completed", "success", "12346");
    const done = (await api.post(`/api/v1/executions/${started.id}/sync`).set(auth()).expect(200)).body;
    expect(done.status).toBe("SUCCEEDED");
    expect(stage(done, "unit").status).toBe("SUCCEEDED");
  });

  it("dispatches independent parallel branches in the same pass", async () => {
    stub.setRun("in_progress", null);
    const before = stub.dispatchCount();
    const id = await createAndPublish("Parallel pipeline", {
      stages: [
        checkoutStage,
        buildStage(),
        {
          ...buildStage(),
          id: "lint",
          name: "Lint",
          type: "CUSTOM_CHECK",
          config: { repo: "hemas/payments", workflowId: "12346" },
        },
      ],
      connections: [
        { from: "checkout", to: "build" },
        { from: "checkout", to: "lint" },
      ],
    });

    const started = (await trigger(id, { ref: "main" }).expect(201)).body;
    expect(stage(started, "build").status).toBe("RUNNING");
    expect(stage(started, "lint").status).toBe("RUNNING");
    expect(stub.dispatchCount() - before).toBe(2);

    stub.setRun("completed", "success");
    stub.setRun("completed", "success", "12346");
    const done = (await api.post(`/api/v1/executions/${started.id}/sync`).set(auth()).expect(200)).body;
    expect(done.status).toBe("SUCCEEDED");
  });

  it("blocks downstream stages on failed prerequisites (SKIPPED) unless onFailure=CONTINUE", async () => {
    stub.setRun("in_progress", null);
    const id = await createAndPublish("Gate pipeline", {
      stages: [
        checkoutStage,
        // Missing workflowId — dispatch fails honestly.
        { ...buildStage({ config: { repo: "hemas/payments" } }) },
        { ...buildStage(), id: "blocked", name: "Blocked stage", type: "UNIT_TEST" },
        {
          id: "notify",
          name: "Notify anyway",
          type: "NOTIFICATION",
          config: {},
        },
      ],
      connections: [
        { from: "checkout", to: "build" },
        { from: "build", to: "blocked" },
        { from: "build", to: "notify" },
      ],
    });
    // The pipeline only publishes with valid stage config — relax the CI
    // stage's onFailure so the blocking stage is the interesting one.
    const blocked = (await trigger(id, { ref: "main" }).expect(201)).body;
    expect(stage(blocked, "build").status).toBe("FAILED");
    expect(stage(blocked, "blocked").status).toBe("SKIPPED");
    expect(stage(blocked, "blocked").error).toContain('Prerequisite stage "Build & test" failed');
    expect(blocked.status).toBe("FAILED");
  });

  it("allows downstream stages past a failed prerequisite with onFailure=CONTINUE", async () => {
    stub.setRun("in_progress", null);
    const id = await createAndPublish("Continue-on-failure pipeline", {
      stages: [
        checkoutStage,
        { ...buildStage({ config: { repo: "hemas/payments" } }), onFailure: "CONTINUE" },
        {
          id: "notify",
          name: "Notify regardless",
          type: "NOTIFICATION",
          config: {},
        },
      ],
      connections: [
        { from: "checkout", to: "build" },
        { from: "build", to: "notify" },
      ],
    });
    const res = (await trigger(id, { ref: "main" }).expect(201)).body;
    expect(stage(res, "build").status).toBe("FAILED");
    expect(stage(res, "notify").status).toBe("SUCCEEDED");
    expect(res.status).toBe("FAILED");
  });

  it("evaluates stage conditions deterministically (met / unmet / invalid)", async () => {
    stub.setRun("in_progress", null);
    const withCondition = (condition: string): PipelineDefinitionDTO => ({
      stages: [
        checkoutStage,
        { ...buildStage(), condition },
      ],
      connections: [{ from: "checkout", to: "build" }],
    });

    // Condition met → dispatched.
    const metId = await createAndPublish("Condition met", withCondition('ref == "main"'));
    const met = (await trigger(metId, { ref: "main" }).expect(201)).body;
    expect(stage(met, "build").status).toBe("RUNNING");

    // Condition unmet → SKIPPED, never dispatched.
    const unmetId = await createAndPublish("Condition unmet", withCondition('ref == "main" && trigger != "MANUAL"'));
    const unmet = (await trigger(unmetId, { ref: "develop" }).expect(201)).body;
    expect(stage(unmet, "build").status).toBe("SKIPPED");
    expect(stage(unmet, "build").error).toContain("Condition not met");
    expect(unmet.status).toBe("SUCCEEDED"); // skipped stages are not failures

    // Invalid condition → FAILED with a clear message (never silently passes).
    const badId = await createAndPublish("Invalid condition", withCondition("ref =="));
    const bad = (await trigger(badId, { ref: "main" }).expect(201)).body;
    expect(stage(bad, "build").status).toBe("FAILED");
    expect(stage(bad, "build").error).toContain("Invalid stage condition");
    expect(bad.status).toBe("FAILED");
  });

  it("re-dispatches a provider-confirmed failure when onFailure=RETRY", async () => {
    stub.setRun("in_progress", null);
    const id = await createAndPublish("Retry pipeline", {
      stages: [checkoutStage, { ...buildStage(), onFailure: "RETRY", retryCount: 1 }],
      connections: [{ from: "checkout", to: "build" }],
    });
    const before = stub.dispatchCount();
    const started = (await trigger(id, { ref: "main" }).expect(201)).body;
    expect(stub.dispatchCount() - before).toBe(1);

    // Provider confirms the run failed → auto-retry resets and re-dispatches.
    stub.setRun("completed", "failure");
    const failed = (await api.post(`/api/v1/executions/${started.id}/sync`).set(auth()).expect(200)).body;
    expect(stub.dispatchCount() - before).toBe(2);
    expect(stage(failed, "build").status).toBe("RUNNING");

    stub.setRun("completed", "success");
    const done = (await api.post(`/api/v1/executions/${started.id}/sync`).set(auth()).expect(200)).body;
    expect(done.status).toBe("SUCCEEDED");
  });

  it("marks a stage UNKNOWN when it exceeds its configured timeout without a provider result", async () => {
    stub.setRun("in_progress", null);
    const id = await createAndPublish("Timeout pipeline", {
      stages: [checkoutStage, { ...buildStage(), timeoutSeconds: 10 }],
      connections: [{ from: "checkout", to: "build" }],
    });
    const started = (await trigger(id, { ref: "main" }).expect(201)).body;

    // Simulate the clock: the stage was dispatched 11s ago.
    const record = (await db.pipelineExecutions.listByTenant(tenantId, { skip: 0, limit: 5 }, { pipelineId: id })).items[0];
    const details = record.stageDetails.map((d) =>
      d.stageId === "build" ? { ...d, startedAt: new Date(Date.now() - 11_000) } : d,
    );
    await db.pipelineExecutions.update(record.id, { stageDetails: details });

    const synced = (await api.post(`/api/v1/executions/${started.id}/sync`).set(auth()).expect(200)).body;
    expect(stage(synced, "build").status).toBe("UNKNOWN");
    expect(stage(synced, "build").error).toContain("timeout");
    expect(synced.status).toBe("UNKNOWN");
  });

  it("never re-dispatches a claimed stage after a worker crash (restart safety)", async () => {
    stub.setRun("in_progress", null);
    const id = await createAndPublish("Crash-recovery pipeline", {
      stages: [
        buildStage(),
        {
          ...buildStage(),
          id: "unit",
          name: "Unit tests",
          type: "UNIT_TEST",
          config: { repo: "hemas/payments", workflowId: "12346" },
        },
      ],
      connections: [{ from: "build", to: "unit" }],
    });
    const before = stub.dispatchCount();
    const started = (await trigger(id, { ref: "main" }).expect(201)).body;
    expect(stub.dispatchCount() - before).toBe(1);
    expect(stage(started, "unit").status).toBe("PENDING");

    // Simulate a crash between claim and dispatch: dispatchedAt is set but the
    // stage is still PENDING. The provider may or may not have received the
    // dispatch — seed the provider run to model the worst case.
    const record = (await db.pipelineExecutions.listByTenant(tenantId, { skip: 0, limit: 5 }, { pipelineId: id })).items[0];
    const details = record.stageDetails.map((d) =>
      d.stageId === "unit" ? { ...d, dispatchedAt: new Date() } : d,
    );
    await db.pipelineExecutions.update(record.id, { stageDetails: details });
    stub.seedRun("12346");

    // Provider finishes the build → the crashed stage must be recovered via
    // run discovery, NOT dispatched a second time.
    stub.setRun("completed", "success");
    const synced = (await api.post(`/api/v1/executions/${started.id}/sync`).set(auth()).expect(200)).body;
    expect(stub.dispatchCount() - before).toBe(1);
    expect(stage(synced, "unit").status).toBe("RUNNING"); // recovered, not re-dispatched

    stub.setRun("completed", "success", "12346");
    const done = (await api.post(`/api/v1/executions/${started.id}/sync`).set(auth()).expect(200)).body;
    expect(stub.dispatchCount() - before).toBe(1);
    expect(stage(done, "unit").status).toBe("SUCCEEDED");
    expect(done.status).toBe("SUCCEEDED");
  });

  it("creates at most one execution per pipeline per webhook event (A2.5)", async () => {
    stub.setRun("in_progress", null);
    const id = await createAndPublish(
      "Webhook-triggered pipeline",
      {
        stages: [checkoutStage, buildStage()],
        connections: [{ from: "checkout", to: "build" }],
      },
      [{ type: "SCM_PUSH" }],
    );
    const event = {
      eventType: "push",
      integrationId: scmIntegrationId,
      metadata: { repo: "hemas/payments", branch: "main", commitSha: "abc123def" },
      sourceEventId: "webhook-event-42",
    };
    const actor = { id: "system", email: "system@premortem.local", role: "SYSTEM" };

    const first = await services.executions.triggerFromWebhook(tenantId, event, actor);
    expect(first).toHaveLength(1);

    // Same event re-delivered after a partial failure: no new execution.
    const second = await services.executions.triggerFromWebhook(tenantId, event, actor);
    expect(second).toHaveLength(0);

    const executions = await db.pipelineExecutions.listByTenant(
      tenantId,
      { skip: 0, limit: 50 },
      { pipelineId: id },
    );
    expect(executions.total).toBe(1);
  });

  it("reconciles stale in-flight executions through bounded recovery", async () => {
    stub.setRun("in_progress", null);
    const id = await createAndPublish("Recovery pipeline", {
      stages: [checkoutStage, buildStage()],
      connections: [{ from: "checkout", to: "build" }],
    });
    await trigger(id, { ref: "main" }).expect(201);

    // Age the execution beyond the stale threshold.
    const record = (await db.pipelineExecutions.listByTenant(tenantId, { skip: 0, limit: 5 }, { pipelineId: id })).items[0];
    await db.pipelineExecutions.update(record.id, { updatedAt: new Date(Date.now() - 10 * 60_000) });

    const before = enqueued.length;
    const requeued = await services.executions.reconcileStale({ olderThanMs: 120_000, limit: 10 });
    expect(requeued).toBe(1);
    const job = enqueued.slice(before).find((j) => j.queue === "ci-events");
    expect(job).toBeTruthy();
    expect(job!.data).toMatchObject({ executionId: record.id, pollCount: 0 });

    // Bounded: repeated reconciles do not spam the queue forever.
    const second = await services.executions.reconcileStale({ olderThanMs: 120_000, limit: 10 });
    const third = await services.executions.reconcileStale({ olderThanMs: 120_000, limit: 10 });
    const fourth = await services.executions.reconcileStale({ olderThanMs: 120_000, limit: 10 });
    expect(second + third + fourth).toBeLessThanOrEqual(2);
  });
});

/**
 * B5 — security scan pipeline stages (SAST_SCAN / SCA_SCAN / SECRET_SCAN).
 * Scan stages are platform-internal: dispatch requests a real scan from the
 * Security Command Center and the stage tracks the actual scan record.
 * Nothing is fabricated — statuses only ever reflect the scan's state.
 */
describe("Security scan pipeline stages (B5)", () => {
  let db: Db;
  let app: Express;
  let services: AppServices;
  let api: ReturnType<typeof request.agent>;
  let tenantId = "";
  let accessToken = "";
  const enqueued: { queue: string; data: Record<string, unknown> }[] = [];
  const stub = githubActionsStub();

  beforeAll(async () => {
    db = createFakeDb();
    const created = createApp({
      db,
      config: testConfig(),
      httpFactory: () => stub.client,
      enqueue: async (job) => {
        enqueued.push(job);
      },
    });
    app = created.app;
    services = created.services;
    api = request.agent(app);

    const res = await api
      .post("/api/v1/auth/register")
      .send({ name: "Admin User", email: "admin@scanstages.test", password: PASSWORD })
      .expect(201);
    accessToken = res.body.accessToken as string;
    tenantId = (res.body.tenants as { id: string }[])[0].id;

    await services.integrations.create(
      tenantId,
      {
        connectorId: "github-scm",
        name: "Hemas GitHub",
        config: { organization: "hemas" },
        credentials: { token: "ghp_test_token" },
      },
      { id: "u1", email: "admin@scanstages.test", role: "SUPER_ADMIN" },
    );
  });

  const auth = () => ({ Authorization: `Bearer ${accessToken}` });

  const createAndPublish = async (name: string, definition: PipelineDefinitionDTO): Promise<string> => {
    const created = await api
      .post("/api/v1/pipelines")
      .set(auth())
      .send({ name, definition, triggers: [{ type: "MANUAL" }] })
      .expect(201);
    const id = created.body.id as string;
    await api.post(`/api/v1/pipelines/${id}/publish`).set(auth()).expect(200);
    return id;
  };

  const trigger = (pipelineId: string, body: Record<string, unknown>) =>
    api.post(`/api/v1/pipelines/${pipelineId}/executions`).set(auth()).send(body);

  const sync = (executionId: string) =>
    api.post(`/api/v1/executions/${executionId}/sync`).set(auth()).expect(200);

  const detailOf = (
    execution: {
      stageDetails: {
        stageId: string;
        status: string;
        error?: string;
        externalRef?: { scanId?: string };
        config?: Record<string, unknown>;
      }[];
    },
    id: string,
  ) => execution.stageDetails.find((d) => d.stageId === id)!;

  const scanSummary = (outcome: ScanOutcome, extra: Partial<ScanResultSummary> = {}): ScanResultSummary => ({
    scanner: "SEMGREP_SAST",
    outcome,
    exitCode: outcome === "COMPLETED" ? 0 : 1,
    startedAt: new Date(),
    finishedAt: new Date(),
    durationMs: 10,
    findings: [],
    truncated: false,
    ...extra,
  });

  const scansEnqueued = () => enqueued.filter((j) => j.queue === "security-scans");

  const scanStage = (id: string, extra: Record<string, unknown> = {}) => ({
    id,
    name: `Scan ${id}`,
    type: "SAST_SCAN" as const,
    config: { repo: "hemas/payments" },
    ...extra,
  });

  it("dispatches scan stages as real Security Command Center scans and tracks their completion", async () => {
    const id = await createAndPublish("Scan pipeline", {
      stages: [checkoutStage, scanStage("sast")],
      connections: [{ from: "checkout", to: "sast" }],
    });
    const started = (await trigger(id, { ref: "develop", commitSha: "abc123def456" }).expect(201)).body;
    const sast = detailOf(started, "sast");
    expect(sast.status).toBe("RUNNING");
    expect(sast.externalRef?.scanId).toBeTruthy();

    // A real scan record exists with pipeline context — never fabricated.
    const scan = await db.securityScans.findById(sast.externalRef!.scanId!);
    expect(scan).toBeTruthy();
    expect(scan!.scanner).toBe("SEMGREP_SAST");
    expect(scan!.repository).toBe("hemas/payments");
    expect(scan!.branch).toBe("develop");
    expect(scan!.commitSha).toBe("abc123def456");
    expect(scan!.trigger).toBe("PIPELINE_STAGE");
    expect(scan!.triggerRef).toBe(`execution:${started.id}:stage:sast`);
    expect(scansEnqueued()).toHaveLength(1); // the very first scan job in this suite

    // The scan is still in flight — the stage must not resolve.
    const pending = (await sync(started.id)).body;
    expect(detailOf(pending, "sast").status).toBe("RUNNING");

    // The scan worker reports a real COMPLETED summary → the stage succeeds.
    await services.securityScans.complete(scan!.id, scanSummary("COMPLETED"));
    const done = (await sync(started.id)).body;
    expect(detailOf(done, "sast").status).toBe("SUCCEEDED");
    expect(done.status).toBe("SUCCEEDED");
  });

  it("maps failed, timed-out and truncated scans to FAILED stages — never a fabricated pass", async () => {
    const id = await createAndPublish("Scan outcomes pipeline", {
      stages: [
        checkoutStage,
        scanStage("sast-fail"),
        scanStage("sca", { type: "SCA_SCAN" }),
        scanStage("secrets", { type: "SECRET_SCAN" }),
      ],
      connections: [
        { from: "checkout", to: "sast-fail" },
        { from: "checkout", to: "sca" },
        { from: "checkout", to: "secrets" },
      ],
    });
    const before = (await db.securityScans.list(tenantId, { skip: 0, limit: 100 }, {})).total;
    const started = (await trigger(id, { ref: "main" }).expect(201)).body;
    const scans = await db.securityScans.list(tenantId, { skip: 0, limit: 100 }, {});
    expect(scans.total).toBe(before + 3);

    await services.securityScans.complete(
      detailOf(started, "sast-fail").externalRef!.scanId!,
      scanSummary("FAILED", { errorMessage: "semgrep crashed" }),
    );
    await services.securityScans.complete(
      detailOf(started, "sca").externalRef!.scanId!,
      scanSummary("TIMED_OUT"),
    );
    await services.securityScans.complete(
      detailOf(started, "secrets").externalRef!.scanId!,
      scanSummary("INCOMPLETE", { truncated: true }),
    );

    const done = (await sync(started.id)).body;
    expect(detailOf(done, "sast-fail").status).toBe("FAILED");
    expect(detailOf(done, "sast-fail").error).toContain("failed");
    expect(detailOf(done, "sca").status).toBe("FAILED");
    expect(detailOf(done, "sca").error).toContain("timed_out");
    expect(detailOf(done, "secrets").status).toBe("FAILED");
    expect(detailOf(done, "secrets").error).toContain("truncated/incomplete");
    expect(done.status).toBe("FAILED");
  });

  it("fails honestly when a scan stage has no repository configured", async () => {
    const id = await createAndPublish("Missing-repo pipeline", {
      stages: [checkoutStage, scanStage("sast", { config: {} })],
      connections: [{ from: "checkout", to: "sast" }],
    });
    const before = scansEnqueued().length;
    const started = (await trigger(id, { ref: "main" }).expect(201)).body;
    expect(detailOf(started, "sast").status).toBe("FAILED");
    expect(detailOf(started, "sast").error).toContain("config.repo");
    expect(scansEnqueued().length).toBe(before); // no scan was ever requested
  });

  it("keeps scan stages CANCELLING until the scan resolves — the scan truth wins", async () => {
    const id = await createAndPublish("Cancel scan pipeline", {
      stages: [checkoutStage, scanStage("sast")],
      connections: [{ from: "checkout", to: "sast" }],
    });
    const started = (await trigger(id, { ref: "main" }).expect(201)).body;
    const scanId = detailOf(started, "sast").externalRef!.scanId!;

    // No scan-cancel backend exists: cancellation must not fake a CANCELLED
    // scan — the stage stays CANCELLING until the scan reaches a terminal state.
    const cancelled = (await api.post(`/api/v1/executions/${started.id}/cancel`).set(auth()).expect(200)).body;
    expect(cancelled.status).toBe("CANCELLING");
    expect(detailOf(cancelled, "sast").status).toBe("CANCELLING");
    expect(detailOf(cancelled, "sast").error).toContain("not supported");
    const scan = await db.securityScans.findById(scanId);
    expect(scan!.status).toBe("PENDING"); // the scan itself was never touched

    // The scan completes despite the request — provider truth wins.
    await services.securityScans.complete(scanId, scanSummary("COMPLETED"));
    const resolved = (await sync(started.id)).body;
    expect(detailOf(resolved, "sast").status).toBe("SUCCEEDED");
    expect(detailOf(resolved, "sast").error).toContain("before the cancellation took effect");
    expect(resolved.status).toBe("SUCCEEDED");
  });

  it("resolves a cancelled scan stage as CANCELLED when the scan record is CANCELLED", async () => {
    const id = await createAndPublish("Cancelled scan pipeline", {
      stages: [checkoutStage, scanStage("sast")],
      connections: [{ from: "checkout", to: "sast" }],
    });
    const started = (await trigger(id, { ref: "main" }).expect(201)).body;
    const scanId = detailOf(started, "sast").externalRef!.scanId!;

    await api.post(`/api/v1/executions/${started.id}/cancel`).set(auth()).expect(200);
    // The scan worker itself reports a cancelled terminal state.
    await db.securityScans.update(scanId, { status: "CANCELLED", finishedAt: new Date() });
    const resolved = (await sync(started.id)).body;
    expect(detailOf(resolved, "sast").status).toBe("CANCELLED");
    expect(resolved.status).toBe("CANCELLED");
  });

  it("re-dispatches a failed scan stage when onFailure=RETRY (a fresh scan)", async () => {
    const id = await createAndPublish("Scan retry pipeline", {
      stages: [checkoutStage, scanStage("sast", { onFailure: "RETRY", retryCount: 1 })],
      connections: [{ from: "checkout", to: "sast" }],
    });
    const before = scansEnqueued().length;
    const started = (await trigger(id, { ref: "main" }).expect(201)).body;
    const firstScanId = detailOf(started, "sast").externalRef!.scanId!;
    expect(scansEnqueued().length).toBe(before + 1);

    await services.securityScans.complete(firstScanId, scanSummary("FAILED"));
    const retried = (await sync(started.id)).body;
    expect(detailOf(retried, "sast").status).toBe("RUNNING");
    expect(scansEnqueued().length).toBe(before + 2);
    const secondScanId = detailOf(retried, "sast").externalRef!.scanId!;
    expect(secondScanId).not.toBe(firstScanId);

    await services.securityScans.complete(secondScanId, scanSummary("COMPLETED"));
    const done = (await sync(started.id)).body;
    expect(detailOf(done, "sast").status).toBe("SUCCEEDED");
    expect(done.status).toBe("SUCCEEDED");
  });

  it("marks a scan stage UNKNOWN when it exceeds its timeout without a terminal scan", async () => {
    const id = await createAndPublish("Scan timeout pipeline", {
      stages: [checkoutStage, scanStage("sast", { timeoutSeconds: 10 })],
      connections: [{ from: "checkout", to: "sast" }],
    });
    const started = (await trigger(id, { ref: "main" }).expect(201)).body;

    const record = (await db.pipelineExecutions.listByTenant(tenantId, { skip: 0, limit: 5 }, { pipelineId: id })).items[0];
    const details = record.stageDetails.map((d) =>
      d.stageId === "sast" ? { ...d, startedAt: new Date(Date.now() - 11_000) } : d,
    );
    await db.pipelineExecutions.update(record.id, { stageDetails: details });

    const synced = (await sync(started.id)).body;
    expect(detailOf(synced, "sast").status).toBe("UNKNOWN");
    expect(detailOf(synced, "sast").error).toContain("timeout");
  });

  it("never re-dispatches a claimed scan stage and reports a lost scan reference honestly", async () => {
    const id = await createAndPublish("Scan crash pipeline", {
      stages: [checkoutStage, scanStage("sast")],
      connections: [{ from: "checkout", to: "sast" }],
    });
    const started = (await trigger(id, { ref: "main" }).expect(201)).body;
    const before = scansEnqueued().length;

    // Simulate a crash between claim and dispatch: dispatchedAt is set but
    // the stage is still PENDING and no scan reference was recorded.
    const record = (await db.pipelineExecutions.listByTenant(tenantId, { skip: 0, limit: 5 }, { pipelineId: id })).items[0];
    const details = record.stageDetails.map((d) =>
      d.stageId === "sast"
        ? { ...d, status: "PENDING" as const, dispatchedAt: new Date(), externalRef: undefined }
        : d,
    );
    await db.pipelineExecutions.update(record.id, { stageDetails: details });

    // Recovery marks the stage RUNNING (never re-dispatched — no new scan).
    const recovered = (await sync(started.id)).body;
    expect(detailOf(recovered, "sast").status).toBe("RUNNING");
    expect(scansEnqueued()).toHaveLength(before);

    // The claim lost its scan reference — the stage resolves UNKNOWN, honestly.
    const resolved = (await sync(started.id)).body;
    expect(detailOf(resolved, "sast").status).toBe("UNKNOWN");
    expect(detailOf(resolved, "sast").error).toContain("lost its scan reference");
  });

  describe("Security release gate (B6)", () => {
    const deploymentStage = (id: string, extra: Record<string, unknown> = {}) => ({
      id,
      name: `Release ${id}`,
      type: "DEPLOYMENT" as const,
      config: { repo: "hemas/payments" },
      ...extra,
    });

    // Tenant-level policies apply to EVERY gate evaluation, so each scenario
    // must start from a clean slate. This sweep catches anything leaked by a
    // failing assertion, so one failure cannot poison every later test.
    afterEach(async () => {
      const policies = (
        await db.securityPolicies.listByTenant(tenantId, { skip: 0, limit: 100 }, {})
      ).items;
      for (const policy of policies) await db.securityPolicies.delete(policy.id);
    });

    it("fails the DEPLOYMENT stage with INSUFFICIENT_EVIDENCE when no policy applies", async () => {
      // Gap 4: a gate with no applicable policy fails closed instead of
      // passing — no evidence means no deployment.
      const id = await createAndPublish("Gate pass pipeline", {
        stages: [checkoutStage, deploymentStage("deploy", { config: { repo: "hemas/gate-pass" } })],
        connections: [{ from: "checkout", to: "deploy" }],
      });
      const started = (await trigger(id, { ref: "main" }).expect(201)).body;
      expect(detailOf(started, "deploy").status).toBe("FAILED");
      expect(detailOf(started, "deploy").error).toContain("INSUFFICIENT_EVIDENCE");
      expect(started.status).toBe("FAILED");
    });

    it("fails the DEPLOYMENT stage, blocks downstream stages and records the verdict on BLOCK", async () => {
      const policy = await db.securityPolicies.create({
        tenantId,
        name: "Block criticals",
        rules: [{ type: "MAX_FINDINGS", severity: "CRITICAL", limit: 0 }],
        enabled: true,
      });
      await db.securityFindings.upsertMany([
        {
          tenantId,
          scanId: "scan_seed",
          dedupKey: "seed:block:1",
          scanner: "SEMGREP_SAST",
          ruleId: "crit-1",
          severity: "CRITICAL",
          repository: "hemas/gate-block",
          message: "seeded critical",
        },
      ]);
      const id = await createAndPublish("Gate block pipeline", {
        stages: [
          checkoutStage,
          deploymentStage("deploy", { config: { repo: "hemas/gate-block" } }),
          { id: "after", name: "After release", type: "NOTIFICATION", config: {} },
        ],
        connections: [
          { from: "checkout", to: "deploy" },
          { from: "deploy", to: "after" },
        ],
      });
      const started = (await trigger(id, { ref: "main" }).expect(201)).body;
      expect(detailOf(started, "deploy").status).toBe("FAILED");
      expect(detailOf(started, "deploy").error).toContain("Security release gate BLOCKED");
      expect(detailOf(started, "deploy").config).toEqual({
        repo: "hemas/gate-block",
        gateVerdict: "BLOCK",
      });
      // Downstream stages never run past a blocked gate.
      expect(detailOf(started, "after").status).toBe("SKIPPED");
      expect(started.status).toBe("FAILED");
      await db.securityPolicies.delete(policy.id);
    });

    it("fails the DEPLOYMENT stage with INSUFFICIENT_EVIDENCE when a mandatory scan is missing", async () => {
      const policy = await db.securityPolicies.create({
        tenantId,
        name: "Require SAST",
        rules: [{ type: "REQUIRE_SCAN", scanner: "SEMGREP_SAST" }],
        enabled: true,
      });
      const id = await createAndPublish("Gate evidence pipeline", {
        stages: [checkoutStage, deploymentStage("deploy", { config: { repo: "hemas/gate-evidence" } })],
        connections: [{ from: "checkout", to: "deploy" }],
      });
      const started = (await trigger(id, { ref: "main" }).expect(201)).body;
      expect(detailOf(started, "deploy").status).toBe("FAILED");
      expect(detailOf(started, "deploy").error).toContain("INSUFFICIENT_EVIDENCE");
      expect(started.status).toBe("FAILED");
      await db.securityPolicies.delete(policy.id);
    });

    it("passes the gate when the mandatory scan completed untruncated", async () => {
      const policy = await db.securityPolicies.create({
        tenantId,
        name: "Require SCA",
        rules: [{ type: "REQUIRE_SCAN", scanner: "TRIVY" }],
        enabled: true,
      });
      await db.securityScans.create({
        tenantId,
        scanner: "TRIVY",
        repository: "hemas/gate-clear",
        branch: "main",
        trigger: "PIPELINE_STAGE",
        status: "COMPLETED",
        outcome: "COMPLETED",
        truncated: false,
      });
      const id = await createAndPublish("Gate clear pipeline", {
        stages: [checkoutStage, deploymentStage("deploy", { config: { repo: "hemas/gate-clear" } })],
        connections: [{ from: "checkout", to: "deploy" }],
      });
      const started = (await trigger(id, { ref: "main" }).expect(201)).body;
      expect(detailOf(started, "deploy").status).toBe("SUCCEEDED");
      expect(started.status).toBe("SUCCEEDED");
      await db.securityPolicies.delete(policy.id);
    });

    it("rejects publishing a DEPLOYMENT stage with no repository", async () => {
      // A repo-less gate can never evaluate — publish must reject it rather
      // than letting every run fail at the gate.
      const created = await api
        .post("/api/v1/pipelines")
        .set(auth())
        .send({
          name: "Gate no-repo pipeline",
          definition: {
            stages: [checkoutStage, deploymentStage("deploy", { config: {} })],
            connections: [{ from: "checkout", to: "deploy" }],
          },
          triggers: [{ type: "MANUAL" }],
        })
        .expect(201);
      const res = await api
        .post(`/api/v1/pipelines/${created.body.id}/publish`)
        .set(auth())
        .expect(400);
      expect((res.body.error.details.issues as { code: string }[]).map((i) => i.code)).toContain(
        "deployment_repo_missing",
      );
    });

    it("applies project-scoped policies only to pipelines of that project", async () => {
      const policy = await db.securityPolicies.create({
        tenantId,
        name: "Project secret gate",
        projectId: "proj-x",
        rules: [{ type: "BLOCK_SECRET" }],
        enabled: true,
      });
      await db.securityFindings.upsertMany([
        {
          tenantId,
          scanId: "scan_seed",
          dedupKey: "seed:proj:1",
          scanner: "GITLEAKS",
          ruleId: "aws-key",
          severity: "CRITICAL",
          repository: "hemas/gate-proj",
          message: "seeded secret",
        },
      ]);

      // A pipeline without a project is not governed by the project policy —
      // and without any applicable policy the gate fails closed (gap 4).
      const plainId = await createAndPublish("Gate plain pipeline", {
        stages: [checkoutStage, deploymentStage("deploy", { config: { repo: "hemas/gate-proj" } })],
        connections: [{ from: "checkout", to: "deploy" }],
      });
      const plain = (await trigger(plainId, { ref: "main" }).expect(201)).body;
      expect(detailOf(plain, "deploy").status).toBe("FAILED");
      expect(detailOf(plain, "deploy").error).toContain("INSUFFICIENT_EVIDENCE");

      // The same definition attached to the governed project is blocked.
      const created = await api
        .post("/api/v1/pipelines")
        .set(auth())
        .send({
          name: "Gate project pipeline",
          projectId: "proj-x",
          definition: {
            stages: [checkoutStage, deploymentStage("deploy", { config: { repo: "hemas/gate-proj" } })],
            connections: [{ from: "checkout", to: "deploy" }],
          },
          triggers: [{ type: "MANUAL" }],
        })
        .expect(201);
      await api.post(`/api/v1/pipelines/${created.body.id}/publish`).set(auth()).expect(200);
      const blocked = (await trigger(created.body.id, { ref: "main" }).expect(201)).body;
      expect(detailOf(blocked, "deploy").status).toBe("FAILED");
      expect(detailOf(blocked, "deploy").error).toContain("BLOCKED");

      await db.securityPolicies.delete(policy.id);
    });
  });
});
