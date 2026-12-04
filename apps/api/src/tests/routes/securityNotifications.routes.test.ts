import request from "supertest";
import { beforeAll, describe, expect, it } from "vitest";
import type { Express } from "express";
import { createApp, AppServices } from "../../app";
import { createLogger } from "../../logger";
import { hashPassword } from "../../security/password";
import { Db } from "../../repos";
import { createFakeDb } from "../helpers/fakeDb";
import { testConfig } from "../helpers/testConfig";

const PASSWORD = "Passw0rd!Secure1";
createLogger("error");

const agent = (app: Express) => request.agent(app);

/**
 * Security notification outbox API (B7): read-only views of the durable
 * outbox. Entries are produced by server-side hooks and sweeps — there is no
 * create route. Responses show the honest delivery state: PENDING is never
 * presented as SENT, and FAILED entries carry the last delivery error.
 */
describe("Security notifications API (B7)", () => {
  let db: Db;
  let app: Express;
  let services: AppServices;
  let api: ReturnType<typeof agent>;
  let tenantId = "";
  let otherTenantId = "";
  const enqueued: { queue: string; data: Record<string, unknown> }[] = [];
  const state = {
    accessToken: "",
    csrfToken: "",
    viewerToken: "",
    notificationId: "",
  };

  const auth = () => ({ Authorization: `Bearer ${state.accessToken}` });
  const viewerAuth = () => ({ Authorization: `Bearer ${state.viewerToken}` });

  beforeAll(async () => {
    db = createFakeDb();
    const created = createApp({
      db,
      config: testConfig(),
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

    // A VIEWER has no security:read — used for RBAC denial.
    const viewer = await db.users.create({
      email: "viewer@test.org",
      passwordHash: await hashPassword(PASSWORD),
      name: "Viewer User",
      status: "ACTIVE",
    });
    await db.memberships.create({ userId: viewer.id, tenantId, role: "VIEWER" });
    const login = await api
      .post("/api/v1/auth/login")
      .send({ email: "viewer@test.org", password: PASSWORD })
      .expect(200);
    state.viewerToken = login.body.accessToken as string;

    // A second tenant with its own recipient, for isolation checks.
    const other = await db.tenants.create({ name: "Other Org", slug: "other-org" });
    otherTenantId = other.id;
    const otherUser = await db.users.create({
      email: "other@test.org",
      passwordHash: await hashPassword(PASSWORD),
      name: "Other Admin",
      status: "ACTIVE",
    });
    await db.memberships.create({
      userId: otherUser.id,
      tenantId: otherTenantId,
      role: "SUPER_ADMIN",
    });

    // Seed outbox entries through the real hooks path (notify), so the API
    // serves honest PENDING records — no create route exists.
    const result = await services.securityNotifications.notify(tenantId, {
      type: "CRITICAL_FINDING",
      key: "critical-finding:f1",
      subject: "[Pre-Mortem AI] New critical finding: CVE-2024-1234",
      body: "A new CRITICAL finding (CVE-2024-1234) in repository hemas/payments.",
      metadata: { findingId: "f1", repository: "hemas/payments" },
    });
    expect(result.created).toBe(1);
    await services.securityNotifications.notify(otherTenantId, {
      type: "CRITICAL_FINDING",
      key: "critical-finding:f2",
      subject: "[Pre-Mortem AI] New critical finding: CVE-2024-5678",
      body: "A new CRITICAL finding (CVE-2024-5678) in repository hemas/web.",
      metadata: { findingId: "f2", repository: "hemas/web" },
    });

    const { items } = await services.securityNotifications.list(
      tenantId,
      { skip: 0, limit: 10 },
      {},
    );
    state.notificationId = items[0].id;
  });

  describe("GET /api/v1/security/notifications", () => {
    it("lists outbox entries with honest PENDING state and no internal fields", async () => {
      const res = await api
        .get("/api/v1/security/notifications")
        .set(auth())
        .expect(200);

      expect(res.body.total).toBe(1); // tenant-scoped
      const item = (res.body.items as Record<string, unknown>[])[0];
      expect(item.status).toBe("PENDING");
      expect(item.attempts).toBe(0);
      expect(item.sentAt).toBeNull();
      expect(item).not.toHaveProperty("dedupKey");
      expect(item).not.toHaveProperty("tenantId");
    });

    it("honors eventType and status filters", async () => {
      const byType = await api
        .get("/api/v1/security/notifications?eventType=CRITICAL_FINDING")
        .set(auth())
        .expect(200);
      expect(byType.body.total).toBe(1);

      const noPendingSecret = await api
        .get("/api/v1/security/notifications?eventType=SECRET_DETECTED")
        .set(auth())
        .expect(200);
      expect(noPendingSecret.body.total).toBe(0);

      const byStatus = await api
        .get("/api/v1/security/notifications?status=SENT")
        .set(auth())
        .expect(200);
      expect(byStatus.body.total).toBe(0);
    });

    it("is denied to unauthenticated callers and roles without security:read", async () => {
      await request(app).get("/api/v1/security/notifications").expect(401);
      await api
        .get("/api/v1/security/notifications")
        .set(viewerAuth())
        .expect(403);
    });
  });

  describe("GET /api/v1/security/notifications/:notificationId", () => {
    it("returns the tenant-scoped outbox entry", async () => {
      const res = await api
        .get(`/api/v1/security/notifications/${state.notificationId}`)
        .set(auth())
        .expect(200);
      expect(res.body.id).toBe(state.notificationId);
      expect(res.body.eventType).toBe("CRITICAL_FINDING");
      expect(res.body.status).toBe("PENDING");
      expect(res.body).not.toHaveProperty("dedupKey");
    });

    it("presents a FAILED delivery honestly, never as delivered", async () => {
      // No provider is configured in tests — delivery must terminate FAILED
      // with the explicit reason instead of claiming success.
      await services.securityNotifications.deliver(state.notificationId);

      const res = await api
        .get(`/api/v1/security/notifications/${state.notificationId}`)
        .set(auth())
        .expect(200);
      expect(res.body.status).toBe("FAILED");
      expect(res.body.lastError).toBe("no email delivery provider configured");
      expect(res.body.sentAt).toBeNull();
    });

    it("returns 404 for entries owned by another tenant", async () => {
      const other = await db.users.create({
        email: "other-admin@test.org",
        passwordHash: await hashPassword(PASSWORD),
        name: "Other Admin 2",
        status: "ACTIVE",
      });
      await db.memberships.create({
        userId: other.id,
        tenantId: otherTenantId,
        role: "SUPER_ADMIN",
      });
      const login = await api
        .post("/api/v1/auth/login")
        .send({ email: "other-admin@test.org", password: PASSWORD })
        .expect(200);
      const otherAuth = { Authorization: `Bearer ${login.body.accessToken}` };

      await api
        .get(`/api/v1/security/notifications/${state.notificationId}`)
        .set(otherAuth)
        .expect(404);
    });

    it("returns 404 for unknown ids", async () => {
      await api
        .get("/api/v1/security/notifications/nope")
        .set(auth())
        .expect(404);
    });
  });
});
