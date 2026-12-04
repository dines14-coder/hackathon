import request from "supertest";
import { beforeAll, describe, expect, it } from "vitest";
import type { Express } from "express";
import { createApp } from "../../app";
import { AppServices } from "../../app";
import { createLogger } from "../../logger";
import { HttpClient } from "@premortem/connectors";
import { Db } from "../../repos";
import { createFakeDb } from "../helpers/fakeDb";
import { testConfig } from "../helpers/testConfig";

const PASSWORD = "Passw0rd!Secure1";
createLogger("error");

const agent = (app: Express) => request.agent(app);
type Agent = ReturnType<typeof agent>;

/**
 * Stub connector HTTP transport: the SSRF-guarded client is bypassed on
 * purpose in tests so provider calls can be exercised without network access.
 * The production guard is covered by its own unit tests.
 */
function fakeHttp(handler: (url: string, method: string) => { status: number; body: unknown }) {
  const calls: { url: string; method: string }[] = [];
  const client: HttpClient = {
    async request(url, opts) {
      calls.push({ url, method: opts?.method ?? "GET" });
      const res = handler(url, opts?.method ?? "GET");
      return { status: res.status, headers: {}, body: res.body };
    },
  };
  return { client, calls };
}

/** GitHub-flavored stub responses keyed on URL path fragment. */
const githubStub = () => {
  const { client, calls } = fakeHttp((url, method) => {
    if (method === "POST" && url.includes("/actions/workflows/")) {
      return { status: 204, body: null };
    }
    if (url.includes("/user")) return { status: 200, body: { login: "octocat" } };
    if (url.includes("/orgs/hemas/repos")) {
      return {
        status: 200,
        body: [
          {
            id: 1,
            name: "payments",
            full_name: "hemas/payments",
            default_branch: "main",
            private: true,
            html_url: "https://github.com/hemas/payments",
            description: "Payments service",
          },
        ],
      };
    }
    return { status: 404, body: { message: "Not Found" } };
  });
  return { client, calls };
};

describe("Integration Hub API (Phase 2)", () => {
  let db: Db;
  let app: Express;
  let services: AppServices;
  let api: Agent;
  let tenantId = "";
  const state = { accessToken: "", csrfToken: "", integrationId: "", githubCiId: "" };
  const { client: stubHttp, calls: httpCalls } = githubStub();

  const auth = () => ({ Authorization: `Bearer ${state.accessToken}` });

  beforeAll(() => {
    db = createFakeDb();
    const created = createApp({
      db,
      config: testConfig(),
      health: { mongo: () => true, redis: async () => true },
      httpFactory: () => stubHttp,
    });
    app = created.app;
    services = created.services;
    api = agent(app);
  });

  it("registers the first user as Super Admin", async () => {
    const res = await api
      .post("/api/v1/auth/register")
      .send({ name: "Admin User", email: "admin@test.org", password: PASSWORD })
      .expect(201);
    state.accessToken = res.body.accessToken as string;
    state.csrfToken = res.body.csrfToken as string;
    tenantId = (res.body.tenants as { id: string }[])[0].id;
  });

  describe("marketplace catalog", () => {
    it("lists the registered connectors with metadata and never credentials", async () => {
      const res = await api.get("/api/v1/integrations/catalog").set(auth()).expect(200);
      const items = res.body.items as {
        id: string;
        category: string;
        capabilities: string[];
        credentialFields: { key: string }[];
      }[];
      expect(items.map((i) => i.id).sort()).toEqual(["github-ci", "github-scm"]);
      const scm = items.find((i) => i.id === "github-scm")!;
      expect(scm.category).toBe("SCM");
      expect(scm.capabilities).toContain("scm.repositories.read");
      expect(scm.capabilities).toContain("scm.webhooks.push");
      const ci = items.find((i) => i.id === "github-ci")!;
      expect(ci.category).toBe("CI");
      expect(ci.capabilities).toContain("ci.runs.read");
      // The catalog exposes credential FIELD NAMES only — never values or defaults.
      const serialized = JSON.stringify(items);
      expect(serialized).not.toContain("ghp_");
      for (const field of scm.credentialFields) {
        expect(field).not.toHaveProperty("value");
        expect(field).not.toHaveProperty("default");
      }
    });

    it("is denied to unauthenticated callers", async () => {
      await request(app).get("/api/v1/integrations/catalog").expect(401);
    });
  });

  describe("integration lifecycle", () => {
    it("creates a GitHub SCM integration and encrypts credentials", async () => {
      const res = await api
        .post("/api/v1/integrations")
        .set(auth())
        .send({
          connectorId: "github-scm",
          name: "Hemas GitHub",
          config: { organization: "hemas" },
          credentials: { token: "ghp_supersecret1234567890" },
        })
        .expect(201);
      const body = res.body as Record<string, unknown>;
      expect(body.connectorId).toBe("github-scm");
      expect(body.status).toBe("NOT_CONFIGURED");
      expect(body.credentialsConfigured).toBe(true);
      expect(body.enabled).toBe(true);
      state.integrationId = body.id as string;

      // The DTO must never carry credential values.
      expect(JSON.stringify(body)).not.toContain("ghp_supersecret1234567890");

      // The secret store holds ciphertext, not plaintext.
      const stored = await db.secrets.findOne(
        tenantId,
        `integration:${state.integrationId}`,
        "token",
      );
      expect(stored).not.toBeNull();
      expect(stored!.ciphertext).not.toContain("ghp_supersecret1234567890");
      expect(stored!.authTag).toBeTruthy();
    });

    it("rejects unknown connectors, config keys and credential keys", async () => {
      await api
        .post("/api/v1/integrations")
        .set(auth())
        .send({ connectorId: "does-not-exist", name: "X" })
        .expect(400);

      await api
        .post("/api/v1/integrations")
        .set(auth())
        .send({ connectorId: "github-scm", name: "X", config: { evil: "key" } })
        .expect(400);

      await api
        .post("/api/v1/integrations")
        .set(auth())
        .send({ connectorId: "github-scm", name: "X", credentials: { evil: "key" } })
        .expect(400);
    });

    it("lists and reads integrations without exposing credentials", async () => {
      const list = await api.get("/api/v1/integrations").set(auth()).expect(200);
      expect(list.body.total).toBe(1);
      expect(JSON.stringify(list.body)).not.toContain("ghp_supersecret1234567890");

      const got = await api
        .get(`/api/v1/integrations/${state.integrationId}`)
        .set(auth())
        .expect(200);
      expect(got.body.name).toBe("Hemas GitHub");
      expect(got.body.config.organization).toBe("hemas");
      expect(got.body).not.toHaveProperty("credentials");
    });

    it("returns 404 for a cross-tenant integration id (tenant isolation)", async () => {
      const other = await db.tenants.create({ name: "Other", slug: "other" });
      // Service-level check: the same id via another tenant is invisible.
      const viaOtherTenant = await db.integrations.findByTenantAndId(
        other.id,
        state.integrationId,
      );
      expect(viaOtherTenant).toBeNull();
      await expect(services.integrations.get(other.id, state.integrationId, {
        id: "x",
        email: "admin@test.org",
        role: "SUPER_ADMIN",
      })).rejects.toMatchObject({ status: 404 });
    });

    it("tests the connection and records success + audit", async () => {
      const res = await api
        .post(`/api/v1/integrations/${state.integrationId}/test`)
        .set(auth())
        .expect(200);
      expect(res.body.ok).toBe(true);
      expect(res.body.message).toContain("octocat");
      // The connector hit GitHub's identity probe.
      expect(httpCalls.some((c) => c.url.includes("/user"))).toBe(true);

      const got = await api
        .get(`/api/v1/integrations/${state.integrationId}`)
        .set(auth())
        .expect(200);
      expect(got.body.status).toBe("CONNECTED");
      expect(got.body.lastTest.ok).toBe(true);

      const audit = await api.get("/api/v1/audit?action=integration.connection_test").set(auth()).expect(200);
      expect(audit.body.total).toBeGreaterThanOrEqual(1);
      expect(JSON.stringify(audit.body)).not.toContain("ghp_supersecret1234567890");
    });

    it("reports an honest failure when no credentials are configured", async () => {
      const created = await api
        .post("/api/v1/integrations")
        .set(auth())
        .send({ connectorId: "github-scm", name: "No Credentials" })
        .expect(201);
      const res = await api
        .post(`/api/v1/integrations/${created.body.id}/test`)
        .set(auth())
        .expect(200);
      expect(res.body.ok).toBe(false);
      expect(res.body.message).toContain("No credentials");
      const got = await api
        .get(`/api/v1/integrations/${created.body.id}`)
        .set(auth())
        .expect(200);
      expect(got.body.status).toBe("CONFIGURATION_ERROR");
    });

    it("browses repositories through the SCM capability", async () => {
      const res = await api
        .get(`/api/v1/integrations/${state.integrationId}/scm/repositories`)
        .set(auth())
        .expect(200);
      expect(res.body.items).toHaveLength(1);
      expect(res.body.items[0].fullName).toBe("hemas/payments");
      expect(res.body.items[0].private).toBe(true);
    });

    it("fails with 401 when the provider rejects the credentials", async () => {
      const { client: rejectingHttp } = fakeHttp(() => ({
        status: 401,
        body: { message: "Bad credentials" },
      }));
      const rejectingApp = createApp({
        db,
        config: testConfig(),
        httpFactory: () => rejectingHttp,
      }).app;
      const rejectingApi = agent(rejectingApp);
      const login = await rejectingApi
        .post("/api/v1/auth/login")
        .send({ email: "admin@test.org", password: PASSWORD })
        .expect(200);
      const token = login.body.accessToken as string;
      const res = await rejectingApi
        .post(`/api/v1/integrations/${state.integrationId}/test`)
        .set("Authorization", `Bearer ${token}`)
        .expect(200);
      expect(res.body.ok).toBe(false);
      const got = await rejectingApi
        .get(`/api/v1/integrations/${state.integrationId}`)
        .set("Authorization", `Bearer ${token}`)
        .expect(200);
      expect(got.body.status).toBe("CONFIGURATION_ERROR");
    });

    it("denies capability calls on disabled integrations and wrong categories", async () => {
      await api
        .post(`/api/v1/integrations/${state.integrationId}/enabled`)
        .set(auth())
        .send({ enabled: false })
        .expect(200);
      await api
        .get(`/api/v1/integrations/${state.integrationId}/scm/repositories`)
        .set(auth())
        .expect(403);
      await api
        .post(`/api/v1/integrations/${state.integrationId}/enabled`)
        .set(auth())
        .send({ enabled: true })
        .expect(200);

      // A CI connector does not expose SCM capabilities (501, not 500).
      const ci = await api
        .post("/api/v1/integrations")
        .set(auth())
        .send({ connectorId: "github-ci", name: "Hemas CI", credentials: { token: "ghp_ci" } })
        .expect(201);
      state.githubCiId = ci.body.id as string;
      await api
        .get(`/api/v1/integrations/${state.githubCiId}/scm/repositories`)
        .set(auth())
        .expect(501);
      // …and the SCM connector does not expose CI workflows.
      await api
        .get(`/api/v1/integrations/${state.integrationId}/ci/workflows?repo=hemas/payments`)
        .set(auth())
        .expect(501);
    });

    it("resets connection status when credentials change", async () => {
      const res = await api
        .patch(`/api/v1/integrations/${state.integrationId}`)
        .set(auth())
        .send({ credentials: { token: "ghp_rotated9876543210" } })
        .expect(200);
      expect(res.body.status).toBe("NOT_CONFIGURED");
      expect(res.body.lastTest).toBeNull();
      expect(JSON.stringify(res.body)).not.toContain("ghp_rotated9876543210");
    });

    it("deletes an integration together with its credential scope", async () => {
      const before = await db.secrets.list(
        tenantId,
        `integration:${state.integrationId}`,
      );
      expect(before.length).toBeGreaterThan(0);

      await api
        .delete(`/api/v1/integrations/${state.integrationId}`)
        .set(auth())
        .expect(204);

      await api
        .get(`/api/v1/integrations/${state.integrationId}`)
        .set(auth())
        .expect(404);

      const after = await db.secrets.list(tenantId, `integration:${state.integrationId}`);
      expect(after).toHaveLength(0);
    });

    it("denies integration writes for a VIEWER (server-side RBAC)", async () => {
      const invite = await api
        .post("/api/v1/users/invite")
        .set(auth())
        .send({ email: "viewer@test.org", role: "VIEWER" })
        .expect(201);
      await request(app)
        .post("/api/v1/auth/accept-invite")
        .send({ token: invite.body.inviteToken, name: "Viewer User", password: PASSWORD })
        .expect(201);
      const viewerApi = agent(app);
      const viewerLogin = await viewerApi
        .post("/api/v1/auth/login")
        .send({ email: "viewer@test.org", password: PASSWORD })
        .expect(200);
      const viewerToken = viewerLogin.body.accessToken as string;

      await viewerApi
        .post("/api/v1/integrations")
        .set("Authorization", `Bearer ${viewerToken}`)
        .send({ connectorId: "github-scm", name: "Sneaky" })
        .expect(403);
      await viewerApi
        .delete(`/api/v1/integrations/${state.githubCiId}`)
        .set("Authorization", `Bearer ${viewerToken}`)
        .expect(403);
      // Reads stay allowed for viewers.
      await viewerApi
        .get("/api/v1/integrations")
        .set("Authorization", `Bearer ${viewerToken}`)
        .expect(200);
    });
  });

  describe("webhook event monitoring (A2.7)", () => {
    it("lists tenant events with pagination and filters, never payloads", async () => {
      await db.webhookEvents.create({
        tenantId,
        integrationId: state.githubCiId,
        eventType: "push",
        deliveryId: "monitor-1",
        status: "RECEIVED",
        summary: "push to refs/heads/main",
        metadata: { repo: "hemas/payments", branch: "main" },
      });
      await db.webhookEvents.create({
        tenantId,
        integrationId: state.githubCiId,
        eventType: "push",
        deliveryId: "monitor-2",
        status: "FAILED",
        summary: "push to refs/heads/main",
        metadata: { repo: "hemas/payments", branch: "main" },
        enqueueAttempts: 5,
        error: "enqueue attempts exceeded 5 — event was never handed to the queue",
      });

      const list = await api
        .get("/api/v1/integrations/webhook-events")
        .set(auth())
        .expect(200);
      expect(list.body.total).toBe(2);
      expect(list.body.pageSize).toBe(20);
      const failed = (list.body.items as Record<string, unknown>[]).find(
        (e) => e.deliveryId === "monitor-2",
      );
      expect(failed).toMatchObject({ status: "FAILED", enqueueAttempts: 5 });
      expect(failed!.error).toContain("exceeded");
      // Only event metadata — the webhook payload is never persisted, so it
      // can never leak here.
      expect(JSON.stringify(list.body)).not.toContain("payload");

      const filtered = await api
        .get("/api/v1/integrations/webhook-events?status=FAILED")
        .set(auth())
        .expect(200);
      expect(filtered.body.total).toBe(1);
      expect(filtered.body.items[0].deliveryId).toBe("monitor-2");

      const byIntegration = await api
        .get(`/api/v1/integrations/webhook-events?integrationId=${state.githubCiId}`)
        .set(auth())
        .expect(200);
      expect(byIntegration.body.total).toBe(2);

      // Monitoring requires an authenticated, permitted caller.
      await request(app).get("/api/v1/integrations/webhook-events").expect(401);
    });

    it("returns per-status counts for the tenant", async () => {
      const res = await api
        .get("/api/v1/integrations/webhook-events/stats")
        .set(auth())
        .expect(200);
      expect(res.body.counts).toMatchObject({ RECEIVED: 1, FAILED: 1 });
      await request(app).get("/api/v1/integrations/webhook-events/stats").expect(401);
    });
  });
});
