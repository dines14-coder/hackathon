import request from "supertest";
import { beforeAll, describe, expect, it } from "vitest";
import type { Express } from "express";
import { createApp, AppServices } from "../../app";
import { createLogger } from "../../logger";
import { HttpClient } from "@premortem/connectors";
import { hashPassword } from "../../security/password";
import { Db } from "../../repos";
import { createFakeDb } from "../helpers/fakeDb";
import { testConfig } from "../helpers/testConfig";
import { PipelineDefinitionDTO } from "@premortem/shared";

const PASSWORD = "Passw0rd!Secure1";
createLogger("error");

const agent = (app: Express) => request.agent(app);

/**
 * Stateful GitHub Actions stub: dispatch (204), run discovery, run status,
 * branches and cancellation — all through the connector's SSRF-guarded
 * transport contract (tests bypass the network, not the client).
 */
function githubActionsStub() {
  let runStatus = "in_progress";
  let runConclusion: string | null = null;
  const calls: { url: string; method: string }[] = [];
  const client: HttpClient = {
    async request(url, opts) {
      const method = opts?.method ?? "GET";
      calls.push({ url, method });
      const run = () => ({
        id: 987,
        workflow_id: 12345,
        name: "CI",
        status: runStatus,
        conclusion: runConclusion,
        head_branch: "main",
        head_sha: "abc123def456",
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        html_url: "https://github.com/hemas/payments/actions/runs/987",
      });
      if (method === "POST" && url.includes("/dispatches")) {
        return { status: 204, headers: {}, body: null };
      }
      if (method === "POST" && url.includes("/cancel")) {
        return { status: 202, headers: {}, body: {} };
      }
      if (url.includes("/actions/runs/987")) {
        return { status: 200, headers: {}, body: run() };
      }
      if (url.includes("/actions/runs?")) {
        return { status: 200, headers: {}, body: { workflow_runs: [run()] } };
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
    calls,
    setRun(status: string, conclusion: string | null) {
      runStatus = status;
      runConclusion = conclusion;
    },
  };
}

/** checkout → build: the canonical external-CI pipeline shape. */
const executionDefinition = (buildConfig: Record<string, unknown>): PipelineDefinitionDTO => ({
  stages: [
    {
      id: "checkout",
      name: "Checkout source",
      type: "SCM_CHECKOUT",
      provider: "github-scm",
      config: { repo: "hemas/payments" },
    },
    { id: "build", name: "Build & test", type: "BUILD", provider: "github-ci", config: buildConfig },
  ],
  connections: [{ from: "checkout", to: "build" }],
});

describe("Pipeline execution API (Phase 2, Task 4)", () => {
  let db: Db;
  let app: Express;
  let services: AppServices;
  let api: ReturnType<typeof agent>;
  let tenantId = "";
  const enqueued: { queue: string; data: Record<string, unknown> }[] = [];
  const state = {
    accessToken: "",
    csrfToken: "",
    publishedPipelineId: "",
    draftPipelineId: "",
    badConfigPipelineId: "",
    notifyPipelineId: "",
    executionId: "",
    secondUserToken: "",
  };
  const stub = githubActionsStub();

  const auth = () => ({ Authorization: `Bearer ${state.accessToken}` });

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
    api = agent(app);

    const res = await api
      .post("/api/v1/auth/register")
      .send({ name: "Admin User", email: "admin@test.org", password: PASSWORD })
      .expect(201);
    state.accessToken = res.body.accessToken as string;
    state.csrfToken = res.body.csrfToken as string;
    tenantId = (res.body.tenants as { id: string }[])[0].id;

    // Real persisted integrations with stored credentials so dispatch works.
    await services.integrations.create(
      tenantId,
      {
        connectorId: "github-scm",
        name: "Hemas GitHub",
        config: { organization: "hemas" },
        credentials: { token: "ghp_test_token" },
      },
      { id: "u1", email: "admin@test.org", role: "SUPER_ADMIN" },
    );
    await services.integrations.create(
      tenantId,
      {
        connectorId: "github-ci",
        name: "Hemas Actions",
        config: {},
        credentials: { token: "ghp_test_token" },
      },
      { id: "u1", email: "admin@test.org", role: "SUPER_ADMIN" },
    );
  });

  const createAndPublish = async (name: string, definition: PipelineDefinitionDTO): Promise<string> => {
    const created = await api
      .post("/api/v1/pipelines")
      .set(auth())
      .send({ name, definition, triggers: [{ type: "MANUAL" }, { type: "SCM_PUSH" }] })
      .expect(201);
    const id = created.body.id as string;
    await api.post(`/api/v1/pipelines/${id}/publish`).set(auth()).expect(200);
    return id;
  };

  it("publishes a pipeline with real SCM + CI providers", async () => {
    state.publishedPipelineId = await createAndPublish(
      "Release pipeline",
      executionDefinition({ repo: "hemas/payments", workflowId: "12345" }),
    );
  });

  it("rejects execution of a DRAFT pipeline (409)", async () => {
    const created = await api
      .post("/api/v1/pipelines")
      .set(auth())
      .send({ name: "Unpublished", definition: executionDefinition({}) })
      .expect(201);
    state.draftPipelineId = created.body.id as string;
    const res = await api
      .post(`/api/v1/pipelines/${state.draftPipelineId}/executions`)
      .set(auth())
      .send({ ref: "main" })
      .expect(409);
    expect(res.body.error.code).toBe("CONFLICT");
  });

  it("requires authentication", async () => {
    await api.post(`/api/v1/pipelines/${state.publishedPipelineId}/executions`).send({}).expect(401);
  });

  it("triggers a published pipeline: SCM verified, CI dispatched, poll job enqueued", async () => {
    stub.setRun("queued", null);
    const res = await api
      .post(`/api/v1/pipelines/${state.publishedPipelineId}/executions`)
      .set(auth())
      .send({ ref: "main", commitSha: "abc123def456" })
      .expect(201);
    const body = res.body as {
      id: string;
      status: string;
      trigger: string;
      pipelineVersion: number;
      commitSha: string;
      stageStatuses: Record<string, string>;
      stageDetails: {
        stageId: string;
        type: string;
        status: string;
        externalRef?: { provider: string; repo: string; runId?: number; url?: string };
        config?: Record<string, unknown>;
      }[];
    };
    state.executionId = body.id;
    expect(body.status).toBe("RUNNING");
    expect(body.trigger).toBe("MANUAL");
    expect(body.pipelineVersion).toBe(1);
    expect(body.commitSha).toBe("abc123def456");

    const checkout = body.stageDetails.find((d) => d.type === "SCM_CHECKOUT")!;
    expect(checkout.status).toBe("SUCCEEDED");
    expect(checkout.externalRef).toMatchObject({ provider: "github-scm", repo: "hemas/payments" });

    const build = body.stageDetails.find((d) => d.type === "BUILD")!;
    expect(build.status).toBe("RUNNING");
    expect(build.externalRef?.runId).toBe(987);
    expect(build.externalRef?.url).toContain("/actions/runs/987");
    expect(build.config).toMatchObject({ repo: "hemas/payments", workflowId: "12345" });

    expect(body.stageStatuses.build).toBe("RUNNING");
    // Never leaks credentials in the DTO.
    expect(JSON.stringify(res.body)).not.toContain("ghp_test_token");

    // Background sync job for the still-running execution.
    const job = enqueued.find((j) => j.queue === "ci-events");
    expect(job).toBeTruthy();
    expect(job!.data).toMatchObject({ executionId: state.executionId, pollCount: 0 });

    // Trigger audited.
    const audit = await api.get("/api/v1/audit?action=execution.started").set(auth()).expect(200);
    expect(audit.body.total).toBeGreaterThanOrEqual(1);
  });

  it("lists and fetches executions for the pipeline", async () => {
    const list = await api
      .get(`/api/v1/pipelines/${state.publishedPipelineId}/executions`)
      .set(auth())
      .expect(200);
    expect(list.body.total).toBe(1);
    expect(list.body.items[0].id).toBe(state.executionId);

    const listFiltered = await api
      .get(`/api/v1/pipelines/${state.publishedPipelineId}/executions?status=RUNNING`)
      .set(auth())
      .expect(200);
    expect(listFiltered.body.total).toBe(1);

    const one = await api.get(`/api/v1/executions/${state.executionId}`).set(auth()).expect(200);
    expect(one.body.id).toBe(state.executionId);
    expect(one.body.stageDetails).toHaveLength(2);
  });

  it("syncs statuses from the real provider and reaches SUCCEEDED", async () => {
    stub.setRun("in_progress", null);
    const mid = await api
      .post(`/api/v1/executions/${state.executionId}/sync`)
      .set(auth())
      .expect(200);
    expect(mid.body.status).toBe("RUNNING");

    stub.setRun("completed", "success");
    const done = await api
      .post(`/api/v1/executions/${state.executionId}/sync`)
      .set(auth())
      .expect(200);
    expect(done.body.status).toBe("SUCCEEDED");
    expect(done.body.endedAt).toBeTruthy();
    const build = (done.body.stageDetails as { type: string; status: string }[]).find(
      (d) => d.type === "BUILD",
    )!;
    expect(build.status).toBe("SUCCEEDED");

    // Terminal sync is idempotent.
    const again = await api
      .post(`/api/v1/executions/${state.executionId}/sync`)
      .set(auth())
      .expect(200);
    expect(again.body.status).toBe("SUCCEEDED");

    // Real commit sha adopted from the provider run.
    const fresh = await api.get(`/api/v1/executions/${state.executionId}`).set(auth()).expect(200);
    expect(fresh.body.commitSha).toBe("abc123def456");
  });

  it("cancels via provider confirmation (CANCELLING → CANCELLED) and rejects a second cancel", async () => {
    stub.setRun("in_progress", null);
    const triggered = await api
      .post(`/api/v1/pipelines/${state.publishedPipelineId}/executions`)
      .set(auth())
      .send({ ref: "main" })
      .expect(201);
    const id = triggered.body.id as string;
    expect(triggered.body.status).toBe("RUNNING");

    // A requested cancellation is CANCELLING until the provider confirms (A3).
    const cancelRequest = await api.post(`/api/v1/executions/${id}/cancel`).set(auth()).expect(200);
    expect(cancelRequest.body.status).toBe("CANCELLING");
    expect(cancelRequest.body.endedAt).toBeFalsy();
    expect(
      (cancelRequest.body.stageDetails as { status: string }[]).some(
        (d) => d.status === "CANCELLING",
      ),
    ).toBe(true);

    // Provider still reports the run in progress — stays CANCELLING.
    const stillCancelling = await api.post(`/api/v1/executions/${id}/sync`).set(auth()).expect(200);
    expect(stillCancelling.body.status).toBe("CANCELLING");

    // Provider confirms the cancellation — only now is it CANCELLED.
    stub.setRun("completed", "cancelled");
    const confirmed = await api.post(`/api/v1/executions/${id}/sync`).set(auth()).expect(200);
    expect(confirmed.body.status).toBe("CANCELLED");
    expect(confirmed.body.endedAt).toBeTruthy();
    expect(
      (confirmed.body.stageDetails as { status: string }[]).every(
        (d) => d.status === "CANCELLED" || d.status === "SUCCEEDED",
      ),
    ).toBe(true);

    await api.post(`/api/v1/executions/${id}/cancel`).set(auth()).expect(409);
  });

  it("fails honestly when a CI stage lacks dispatch config", async () => {
    state.badConfigPipelineId = await createAndPublish(
      "Broken pipeline",
      executionDefinition({ repo: "hemas/payments" }), // missing workflowId
    );
    const res = await api
      .post(`/api/v1/pipelines/${state.badConfigPipelineId}/executions`)
      .set(auth())
      .send({ ref: "main" })
      .expect(201);
    expect(res.body.status).toBe("FAILED");
    expect(res.body.error).toContain("failed");
    const build = (res.body.stageDetails as { type: string; status: string; error?: string }[]).find(
      (d) => d.type === "BUILD",
    )!;
    expect(build.status).toBe("FAILED");
    expect(build.error).toContain("config.repo and config.workflowId");
    // No poll job for a terminal execution.
    const jobs = enqueued.filter((j) => j.data.executionId === res.body.id);
    expect(jobs).toHaveLength(0);
  });

  it("completes NOTIFICATION stages as platform actions without fabricating CI results", async () => {
    const definition: PipelineDefinitionDTO = {
      stages: [
        {
          id: "checkout",
          name: "Checkout source",
          type: "SCM_CHECKOUT",
          provider: "github-scm",
          config: { repo: "hemas/payments" },
        },
        { id: "notify", name: "Notify team", type: "NOTIFICATION", config: {} },
      ],
      connections: [{ from: "checkout", to: "notify" }],
    };
    state.notifyPipelineId = await createAndPublish("Notify pipeline", definition);
    const before = enqueued.length;
    const res = await api
      .post(`/api/v1/pipelines/${state.notifyPipelineId}/executions`)
      .set(auth())
      .send({ ref: "main" })
      .expect(201);
    expect(res.body.status).toBe("SUCCEEDED");
    const notify = (res.body.stageDetails as { type: string; status: string }[]).find(
      (d) => d.type === "NOTIFICATION",
    )!;
    expect(notify.status).toBe("SUCCEEDED");
    expect(enqueued).toHaveLength(before);
  });

  it("keeps execution records tenant-scoped (404 for other tenants)", async () => {
    // Register is gated to the first user — seed a second tenant directly and
    // log in to mint a valid token for it.
    const tenant2 = await db.tenants.create({ name: "Other Org", slug: "other-org" });
    const other = await db.users.create({
      email: "other@test.org",
      passwordHash: await hashPassword(PASSWORD),
      name: "Other Admin",
      status: "ACTIVE",
    });
    await db.memberships.create({ userId: other.id, tenantId: tenant2.id, role: "SUPER_ADMIN" });
    const login = await api
      .post("/api/v1/auth/login")
      .send({ email: "other@test.org", password: PASSWORD })
      .expect(200);
    state.secondUserToken = login.body.accessToken as string;
    const otherAuth = () => ({ Authorization: `Bearer ${state.secondUserToken}` });

    await api.get(`/api/v1/executions/${state.executionId}`).set(otherAuth()).expect(404);
    await api.post(`/api/v1/executions/${state.executionId}/sync`).set(otherAuth()).expect(404);
    await api.post(`/api/v1/executions/${state.executionId}/cancel`).set(otherAuth()).expect(404);

    const list = await api.get("/api/v1/executions").set(otherAuth()).expect(200);
    expect(list.body.total).toBe(0);
  });
});
