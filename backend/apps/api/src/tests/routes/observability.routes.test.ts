import request from "supertest";
import { beforeAll, describe, expect, it } from "vitest";
import type { Express } from "express";
import { createApp } from "../../app";
import { createLogger } from "../../logger";
import { Db } from "../../repos";
import { createFakeDb } from "../helpers/fakeDb";
import { testConfig } from "../helpers/testConfig";

/**
 * Phase 6 API surface — end-to-end over the real middleware chain:
 * ingestion → search → incidents → alerts → dependencies, with RBAC and
 * tenant scoping enforced by the existing auth layer.
 */
const PASSWORD = "Passw0rd!Secure1";

// Silence request logging while still exercising the real middleware chain.
createLogger("error");

const agent = (app: Express) => request.agent(app);
type Agent = ReturnType<typeof agent>;

describe("Phase 6 observability API", () => {
  let db: Db;
  let app: Express;
  let api: Agent;
  const state = {
    accessToken: "",
    projectId: "",
    logId: "",
    incidentId: "",
  };

  const auth = () => ({ Authorization: `Bearer ${state.accessToken}` });

  beforeAll(async () => {
    db = createFakeDb();
    ({ app } = createApp({
      db,
      config: testConfig(),
      health: { mongo: () => true, redis: async () => true },
    }));
    api = agent(app);

    const res = await api
      .post("/api/v1/auth/register")
      .send({ name: "Admin User", email: "admin@test.org", password: PASSWORD })
      .expect(201);
    state.accessToken = res.body.accessToken as string;

    const project = await api
      .post("/api/v1/projects")
      .set(auth())
      .send({ code: "PAY", name: "Payments", criticality: "HIGH" })
      .expect(201);
    state.projectId = project.body.id as string;
  });

  it("ingests monitoring samples and derives service health", async () => {
    const res = await api
      .post("/api/v1/monitoring/events")
      .set(auth())
      .send({
        source: "PUSH",
        events: [
          { projectId: state.projectId, service: "payments-api", metric: "healthcheck", value: 1 },
          { projectId: state.projectId, service: "payments-api", metric: "responseTimeMs", value: 120 },
        ],
      })
      .expect(201);
    expect(res.body).toEqual({ ingested: 2 });

    const health = await api.get("/api/v1/monitoring/health").set(auth()).expect(200);
    expect(health.body.items).toHaveLength(1);
    expect(health.body.items[0]).toMatchObject({ service: "payments-api", status: "UP" });

    const history = await api
      .get("/api/v1/monitoring/history?service=payments-api")
      .set(auth())
      .expect(200);
    expect(history.body.total).toBe(2);

    const deployments = await api
      .get("/api/v1/monitoring/deployments/status")
      .set(auth())
      .expect(200);
    expect(deployments.body).toMatchObject({ available: false });
  });

  it("rejects monitoring ingestion for a project outside the tenant", async () => {
    const foreign = await db.projects.create({
      tenantId: "tenant-2",
      code: "FOREIGN",
      name: "Foreign",
      techStack: [],
      criticality: "MEDIUM",
      status: "ACTIVE",
    });
    const res = await api
      .post("/api/v1/monitoring/events")
      .set(auth())
      .send({
        events: [{ projectId: foreign.id, service: "svc", metric: "healthcheck", value: 1 }],
      })
      .expect(400);
    expect(res.body.error.code).toBe("BAD_REQUEST");
  });

  it("ingests logs, redacts sensitive content and correlates by request id", async () => {
    const ingest = await api
      .post("/api/v1/logs/ingest")
      .set(auth())
      .send({
        logs: [
          {
            projectId: state.projectId,
            service: "auth",
            severity: "INFO",
            message: "login ok for admin@test.org with password=hunter2secret",
            requestId: "req-42",
            fields: { apiKey: "sk_live_abc123" },
          },
        ],
      })
      .expect(201);
    // Redaction hits: the message plus the sensitive structured field.
    expect(ingest.body).toEqual({ ingested: 1, redacted: 2 });

    const search = await api.get("/api/v1/logs?severity=INFO").set(auth()).expect(200);
    expect(search.body.total).toBe(1);
    expect(search.body.items[0].redacted).toBe(true);
    expect(search.body.items[0].message).not.toContain("hunter2secret");
    expect(JSON.stringify(search.body.items[0].fields)).not.toContain("sk_live_abc123");
    state.logId = search.body.items[0].id as string;

    const byRequest = await api
      .get("/api/v1/logs/by-request/req-42")
      .set(auth())
      .expect(200);
    expect(byRequest.body.items).toHaveLength(1);
    expect(byRequest.body.items[0].requestId).toBe("req-42");
  });

  it("manages the incident lifecycle over the API", async () => {
    const created = await api
      .post("/api/v1/incidents")
      .set(auth())
      .send({
        title: "Payments API down",
        description: "Customers report declines",
        severity: "CRITICAL",
        priority: "P1",
        projectId: state.projectId,
      })
      .expect(201);
    expect(created.body.status).toBe("OPEN");
    expect(created.body.source).toBe("MANUAL");
    expect(created.body.timeline[0].type).toBe("CREATED");
    state.incidentId = created.body.id as string;

    // State machine: OPEN cannot jump straight to CLOSED.
    const invalid = await api
      .patch(`/api/v1/incidents/${state.incidentId}`)
      .set(auth())
      .send({ status: "CLOSED" })
      .expect(400);
    expect(invalid.body.error.code).toBe("BAD_REQUEST");

    const acked = await api
      .patch(`/api/v1/incidents/${state.incidentId}`)
      .set(auth())
      .send({ status: "ACKNOWLEDGED" })
      .expect(200);
    expect(acked.body.status).toBe("ACKNOWLEDGED");

    const commented = await api
      .post(`/api/v1/incidents/${state.incidentId}/comments`)
      .set(auth())
      .send({ body: "investigating the cache layer" })
      .expect(200);
    const timeline = commented.body.timeline as { type: string }[];
    expect(timeline[timeline.length - 1].type).toBe("COMMENT");
  });

  it("attaches evidence and distinguishes root causes from hypotheses", async () => {
    const ev = await api
      .post(`/api/v1/incidents/${state.incidentId}/evidence`)
      .set(auth())
      .send({ kind: "LOG", refId: state.logId, summary: "error log" })
      .expect(200);
    expect(
      (ev.body.timeline as { type: string }[]).some((e) => e.type === "EVIDENCE_ADDED"),
    ).toBe(true);

    // Evidence must exist in the tenant.
    await api
      .post(`/api/v1/incidents/${state.incidentId}/evidence`)
      .set(auth())
      .send({ kind: "LOG", refId: "log_missing" })
      .expect(400);

    const rca = await api
      .post(`/api/v1/incidents/${state.incidentId}/root-causes`)
      .set(auth())
      .send({ title: "Cache eviction", description: "likely cache config" })
      .expect(200);
    expect(rca.body.rootCauses[0].type).toBe("HYPOTHESIS");
    const rcaId = rca.body.rootCauses[0].id as string;

    const confirmed = await api
      .patch(`/api/v1/incidents/${state.incidentId}/root-causes/${rcaId}`)
      .set(auth())
      .send({ type: "CONFIRMED" })
      .expect(200);
    expect(confirmed.body.rootCauses[0].type).toBe("CONFIRMED");
  });

  it("manages alert rules over the API", async () => {
    const rule = await api
      .post("/api/v1/alerts/rules")
      .set(auth())
      .send({
        name: "High error rate",
        metric: "errorCount",
        operator: "GT",
        threshold: 2,
        severity: "CRITICAL",
        projectId: state.projectId,
      })
      .expect(201);
    expect(rule.body.enabled).toBe(true);

    const rules = await api.get("/api/v1/alerts/rules").set(auth()).expect(200);
    expect(rules.body.total).toBe(1);

    const alerts = await api.get("/api/v1/alerts").set(auth()).expect(200);
    expect(alerts.body.total).toBe(0);

    await api
      .patch(`/api/v1/alerts/rules/${rule.body.id}`)
      .set(auth())
      .send({ enabled: false })
      .expect(200);
    await api.delete(`/api/v1/alerts/rules/${rule.body.id}`).set(auth()).expect(204);
  });

  it("enforces SSRF guards on dependency registration", async () => {
    await api
      .post("/api/v1/dependencies")
      .set(auth())
      .send({
        name: "metadata",
        kind: "EXTERNAL_ENDPOINT",
        url: "https://169.254.169.254/latest/meta-data",
      })
      .expect(400);
    await api
      .post("/api/v1/dependencies")
      .set(auth())
      .send({ name: "plain http", kind: "EXTERNAL_ENDPOINT", url: "http://api.example.com/" })
      .expect(400);

    const dep = await api
      .post("/api/v1/dependencies")
      .set(auth())
      .send({
        name: "payments api",
        kind: "INTERNAL_API",
        url: "https://localhost/health",
        projectId: state.projectId,
      })
      .expect(201);
    expect(dep.body.status).toBe("UNKNOWN");

    const deps = await api.get("/api/v1/dependencies").set(auth()).expect(200);
    expect(deps.body.total).toBe(1);

    await api.delete(`/api/v1/dependencies/${dep.body.id}`).set(auth()).expect(204);
  });

  it("enforces RBAC: a VIEWER can read monitoring but not write", async () => {
    const invite = await api
      .post("/api/v1/users/invite")
      .set(auth())
      .send({ email: "viewer@test.org", role: "VIEWER" })
      .expect(201);
    const accepted = await request(app)
      .post("/api/v1/auth/accept-invite")
      .send({ token: invite.body.inviteToken, name: "Viewer User", password: PASSWORD })
      .expect(201);
    const viewerToken = accepted.body.accessToken as string;
    const viewerAuth = () => ({ Authorization: `Bearer ${viewerToken}` });

    await api.get("/api/v1/monitoring/health").set(viewerAuth()).expect(200);
    await api.get("/api/v1/logs").set(viewerAuth()).expect(200);
    await api.get("/api/v1/incidents").set(viewerAuth()).expect(200);

    await api
      .post("/api/v1/logs/ingest")
      .set(viewerAuth())
      .send({ logs: [{ projectId: state.projectId, service: "s", severity: "INFO", message: "m" }] })
      .expect(403);
    await api
      .post("/api/v1/incidents")
      .set(viewerAuth())
      .send({ title: "Nope", severity: "LOW" })
      .expect(403);
    await api
      .post("/api/v1/alerts/rules")
      .set(viewerAuth())
      .send({ name: "nope", metric: "errorCount", operator: "GT", threshold: 1, severity: "INFO" })
      .expect(403);
  });
});
