import request from "supertest";
import { beforeAll, describe, expect, it } from "vitest";
import type { Express } from "express";
import { createApp } from "../../app";
import { createLogger } from "../../logger";
import { Db } from "../../repos";
import { hashPassword } from "../../security/password";
import { createFakeDb } from "../helpers/fakeDb";
import { testConfig } from "../helpers/testConfig";

const PASSWORD = "Passw0rd!Secure1";
const NEW_PASSWORD = "NewPassw0rd!Secure2";

// Silence request logging while still exercising the real middleware chain.
createLogger("error");

const agent = (app: Express) => request.agent(app);
type Agent = ReturnType<typeof agent>;

const cookieHeader = (res: { headers: Record<string, unknown> }): string =>
  String((res.headers["set-cookie"] as unknown as string[] | undefined)?.[0] ?? "");

/** Authorization denials are audited fire-and-forget; give writes a beat. */
const flush = () => new Promise((resolve) => setTimeout(resolve, 100));

describe("API routes", () => {
  describe("health", () => {
    it("reports healthy with injected probes", async () => {
      const db = createFakeDb();
      const { app } = createApp({
        db,
        config: testConfig(),
        health: { mongo: () => true, redis: async () => true },
      });
      const res = await request(app).get("/health").expect(200);
      expect(res.body).toMatchObject({
        status: "ok",
        mongo: "connected",
        redis: "connected",
        version: "0.1.0",
      });
    });

    it("reports degraded when Mongo is unreachable", async () => {
      const db = createFakeDb();
      const { app } = createApp({
        db,
        config: testConfig(),
        health: { mongo: () => false, redis: async () => true },
      });
      const res = await request(app).get("/health").expect(503);
      expect(res.body).toMatchObject({ status: "degraded", mongo: "disconnected" });
    });
  });

  describe("unauthenticated access", () => {
    it("rejects API calls without a token", async () => {
      const db = createFakeDb();
      const { app } = createApp({ db, config: testConfig() });
      const res = await request(app).get("/api/v1/projects").expect(401);
      expect(res.body.error.code).toBe("UNAUTHORIZED");
    });

    it("rejects a malformed bearer token", async () => {
      const db = createFakeDb();
      const { app } = createApp({ db, config: testConfig() });
      const res = await request(app)
        .get("/api/v1/projects")
        .set("Authorization", "Bearer not-a-jwt")
        .expect(401);
      expect(res.body.error.code).toBe("UNAUTHORIZED");
    });
  });

  // One shared db + app: the sequential lifecycle the spec requires verifying
  // (registration gate → auth → CRUD → reset → RBAC → tenant isolation).
  describe("authenticated lifecycle", () => {
    let db: Db;
    let app: Express;
    let api: Agent;
    const state = {
      accessToken: "",
      csrfToken: "",
      projectId: "",
      environmentId: "",
      productionEnvironmentId: "",
    };

    const auth = () => ({ Authorization: `Bearer ${state.accessToken}` });

    beforeAll(() => {
      db = createFakeDb();
      ({ app } = createApp({
        db,
        config: testConfig(),
        health: { mongo: () => true, redis: async () => true },
      }));
      api = agent(app);
    });

    it("registers the first user as Super Admin", async () => {
      const res = await api
        .post("/api/v1/auth/register")
        .send({ name: "Admin User", email: "admin@test.org", password: PASSWORD })
        .expect(201);
      expect(res.body.user.role).toBe("SUPER_ADMIN");
      expect(res.body.user.permissions).toContain("tenant:manage");
      expect(res.body.tenants).toHaveLength(1);
      expect(res.body.accessToken).toBeTruthy();
      expect(res.body.csrfToken).toBeTruthy();
      const cookie = cookieHeader(res);
      expect(cookie).toContain("pmrt=");
      expect(cookie).toContain("HttpOnly");
      expect(cookie).toContain("Path=/api/v1/auth");
      state.accessToken = res.body.accessToken as string;
      state.csrfToken = res.body.csrfToken as string;
    });

    it("rejects a second self-registration", async () => {
      await request(app)
        .post("/api/v1/auth/register")
        .send({ name: "Other", email: "other@test.org", password: PASSWORD })
        .expect(403);
    });

    it("rejects a weak password at registration", async () => {
      const res = await request(app)
        .post("/api/v1/auth/register")
        .send({ name: "Other", email: "weak@test.org", password: "short" })
        .expect(400);
      expect(res.body.error.code).toBe("BAD_REQUEST");
    });

    it("returns the current user for /me", async () => {
      const res = await api.get("/api/v1/me").set(auth()).expect(200);
      expect(res.body.user.email).toBe("admin@test.org");
      expect(res.body.user.role).toBe("SUPER_ADMIN");
      expect(res.body.user.permissions).toContain("project:write");
    });

    it("creates, reads, updates, archives and deletes projects", async () => {
      const created = await api
        .post("/api/v1/projects")
        .set(auth())
        .send({ code: "pay", name: "Payments", criticality: "HIGH" })
        .expect(201);
      expect(created.body.code).toBe("PAY");
      expect(created.body.status).toBe("ACTIVE");
      expect(created.body.criticality).toBe("HIGH");
      state.projectId = created.body.id as string;

      await api
        .post("/api/v1/projects")
        .set(auth())
        .send({ code: "PAY", name: "Duplicate" })
        .expect(409);

      const got = await api.get(`/api/v1/projects/${state.projectId}`).set(auth()).expect(200);
      expect(got.body.name).toBe("Payments");

      const updated = await api
        .patch(`/api/v1/projects/${state.projectId}`)
        .set(auth())
        .send({ description: "Updated description" })
        .expect(200);
      expect(updated.body.description).toBe("Updated description");

      const archived = await api
        .post(`/api/v1/projects/${state.projectId}/archive`)
        .set(auth())
        .send({ archived: true })
        .expect(200);
      expect(archived.body.status).toBe("ARCHIVED");

      const restored = await api
        .post(`/api/v1/projects/${state.projectId}/archive`)
        .set(auth())
        .send({ archived: false })
        .expect(200);
      expect(restored.body.status).toBe("ACTIVE");

      // Deletion requires archive first (throwaway project).
      const tmp = await api
        .post("/api/v1/projects")
        .set(auth())
        .send({ code: "TMP", name: "Temporary" })
        .expect(201);
      await api.delete(`/api/v1/projects/${tmp.body.id}`).set(auth()).expect(400);
      await api
        .post(`/api/v1/projects/${tmp.body.id}/archive`)
        .set(auth())
        .send({ archived: true })
        .expect(200);
      await api.delete(`/api/v1/projects/${tmp.body.id}`).set(auth()).expect(204);
      await api.get(`/api/v1/projects/${tmp.body.id}`).set(auth()).expect(404);
    });

    it("rejects an invalid project code", async () => {
      const res = await api
        .post("/api/v1/projects")
        .set(auth())
        .send({ code: "x", name: "Nope" })
        .expect(400);
      expect(res.body.error.code).toBe("BAD_REQUEST");
    });

    it("manages development and production environments", async () => {
      const dev = await api
        .post("/api/v1/environments")
        .set(auth())
        .send({ projectId: state.projectId, name: "Development", kind: "DEVELOPMENT" })
        .expect(201);
      expect(dev.body.isProduction).toBe(false);
      expect(dev.body.requireRole).toBeUndefined();
      expect(dev.body.projectName).toBe("Payments");
      state.environmentId = dev.body.id as string;

      const prod = await api
        .post("/api/v1/environments")
        .set(auth())
        .send({
          projectId: state.projectId,
          name: "Production",
          kind: "PRODUCTION",
          baseUrl: "https://prod.example.com",
          description: "production restricted details",
        })
        .expect(201);
      expect(prod.body.isProduction).toBe(true);
      expect(prod.body.requireRole).toBe("DEVOPS_ENGINEER");
      expect(prod.body.baseUrl).toBe("https://prod.example.com");
      state.productionEnvironmentId = prod.body.id as string;

      const list = await api
        .get(`/api/v1/environments?projectId=${state.projectId}`)
        .set(auth())
        .expect(200);
      expect(list.body.total).toBe(2);

      const patched = await api
        .patch(`/api/v1/environments/${state.environmentId}`)
        .set(auth())
        .send({ description: "sandbox" })
        .expect(200);
      expect(patched.body.description).toBe("sandbox");

      await api.delete(`/api/v1/environments/${state.environmentId}`).set(auth()).expect(204);
      const after = await api
        .get(`/api/v1/environments?projectId=${state.projectId}`)
        .set(auth())
        .expect(200);
      expect(after.body.total).toBe(1);

      // Environments cannot reference projects from outside the tenant.
      await api
        .post("/api/v1/environments")
        .set(auth())
        .send({ projectId: "unknown-project", name: "Ghost", kind: "DEVELOPMENT" })
        .expect(404);
    });

    it("serves dashboard statistics computed from persisted data", async () => {
      const res = await api.get("/api/v1/platform/dashboard").set(auth()).expect(200);
      expect(res.body.projects).toBe(1);
      expect(res.body.activeProjects).toBe(1);
      expect(res.body.environments).toBe(1);
      expect(res.body.users).toBe(1);
      expect(res.body.pendingInvites).toBe(0);
      expect(res.body.environmentsByKind).toMatchObject({ PRODUCTION: 1 });
      expect(Array.isArray(res.body.recentActivity)).toBe(true);
    });

    it("reads and updates the classification policy", async () => {
      const initial = await api.get("/api/v1/settings/classifications").set(auth()).expect(200);
      expect(initial.body.rules).toHaveLength(4);
      expect(
        initial.body.rules.find((r: { level: string }) => r.level === "RESTRICTED")
          .defaultProviderMode,
      ).toBe("NONE");

      await api
        .put("/api/v1/settings/classifications")
        .set(auth())
        .send({
          rules: [
            {
              level: "PUBLIC",
              defaultProviderMode: "HYBRID",
              allowedProviderModes: ["PRIVATE", "ENTERPRISE_CLOUD", "HYBRID"],
              allowRawTransfer: true,
            },
          ],
        })
        .expect(200);

      const updated = await api.get("/api/v1/settings/classifications").set(auth()).expect(200);
      expect(
        updated.body.rules.find((r: { level: string }) => r.level === "PUBLIC")
          .defaultProviderMode,
      ).toBe("HYBRID");
    });

    it("rotates the refresh session and logs out", async () => {
      const rotated = await api
        .post("/api/v1/auth/refresh")
        .set("X-CSRF-Token", state.csrfToken)
        .expect(200);
      expect(rotated.body.accessToken).toBeTruthy();
      const rotatedCsrf = rotated.body.csrfToken as string;

      await api.post("/api/v1/auth/logout").set("X-CSRF-Token", rotatedCsrf).expect(204);

      // The cookie is gone and the session revoked — refresh must fail.
      await api.post("/api/v1/auth/refresh").set("X-CSRF-Token", rotatedCsrf).expect(401);
    });

    it("resets a forgotten password", async () => {
      // Re-authenticate first (logout above cleared the session cookie).
      const relogin = await api
        .post("/api/v1/auth/login")
        .send({ email: "admin@test.org", password: PASSWORD })
        .expect(200);
      state.accessToken = relogin.body.accessToken as string;
      state.csrfToken = relogin.body.csrfToken as string;

      const forgot = await api
        .post("/api/v1/auth/forgot-password")
        .send({ email: "admin@test.org" })
        .expect(200);
      expect(forgot.body.devResetToken).toBeTruthy();

      await api
        .post("/api/v1/auth/reset-password")
        .send({ token: forgot.body.devResetToken, password: NEW_PASSWORD })
        .expect(200);

      const freshLogin = await api
        .post("/api/v1/auth/login")
        .send({ email: "admin@test.org", password: NEW_PASSWORD })
        .expect(200);
      state.accessToken = freshLogin.body.accessToken as string;
      state.csrfToken = freshLogin.body.csrfToken as string;
    });

    it("invites a VIEWER and enforces RBAC server-side", async () => {
      const invite = await api
        .post("/api/v1/users/invite")
        .set(auth())
        .send({ email: "viewer@test.org", role: "VIEWER" })
        .expect(201);
      expect(invite.body.invite.status).toBe("PENDING");
      expect(invite.body.inviteToken).toBeTruthy();

      const users = await api.get("/api/v1/users").set(auth()).expect(200);
      expect(users.body.total).toBe(1);

      const accepted = await request(app)
        .post("/api/v1/auth/accept-invite")
        .send({ token: invite.body.inviteToken, name: "Viewer User", password: PASSWORD })
        .expect(201);
      expect(accepted.body.user.role).toBe("VIEWER");

      const viewerApi = agent(app);
      const viewerLogin = await viewerApi
        .post("/api/v1/auth/login")
        .send({ email: "viewer@test.org", password: PASSWORD })
        .expect(200);
      const viewerToken = viewerLogin.body.accessToken as string;

      const denied = await viewerApi
        .post("/api/v1/projects")
        .set("Authorization", `Bearer ${viewerToken}`)
        .send({ code: "NOPE", name: "Not allowed" })
        .expect(403);
      expect(denied.body.error.code).toBe("FORBIDDEN");

      await viewerApi
        .get("/api/v1/users")
        .set("Authorization", `Bearer ${viewerToken}`)
        .expect(403);
      await viewerApi
        .get("/api/v1/audit")
        .set("Authorization", `Bearer ${viewerToken}`)
        .expect(403);

      // Environment writes are denied for VIEWER too (environment:write).
      const deniedEnv = await viewerApi
        .post("/api/v1/environments")
        .set("Authorization", `Bearer ${viewerToken}`)
        .send({ projectId: state.projectId, name: "Sneaky", kind: "DEVELOPMENT" })
        .expect(403);
      expect(deniedEnv.body.error.code).toBe("FORBIDDEN");
      await viewerApi
        .patch("/api/v1/environments/env-id")
        .set("Authorization", `Bearer ${viewerToken}`)
        .send({ name: "Renamed" })
        .expect(403);
      await viewerApi
        .delete("/api/v1/environments/env-id")
        .set("Authorization", `Bearer ${viewerToken}`)
        .expect(403);

      // The denial was written to the tenant audit log.
      await flush();
      const audit = await api
        .get("/api/v1/audit?outcome=DENIED")
        .set(auth())
        .expect(200);
      expect(audit.body.total).toBeGreaterThanOrEqual(1);
      expect(
        audit.body.items.some(
          (e: { action: string }) => e.action === "authorization.denied",
        ),
      ).toBe(true);
    });

    it("isolates tenants (cross-tenant ids resolve to 404)", async () => {
      // Seed a second organization with its own project.
      const tenant2 = await db.tenants.create({ name: "OtherOrg", slug: "other-org" });
      const user2 = await db.users.create({
        email: "other@other.org",
        passwordHash: await hashPassword(PASSWORD),
        name: "Other Admin",
        status: "ACTIVE",
      });
      await db.memberships.create({
        userId: user2.id,
        tenantId: tenant2.id,
        role: "SUPER_ADMIN",
      });
      await db.projects.create({
        tenantId: tenant2.id,
        code: "OWN",
        name: "Own Project",
        techStack: [],
        criticality: "LOW",
        status: "ACTIVE",
      });

      const otherApi = agent(app);
      const otherLogin = await otherApi
        .post("/api/v1/auth/login")
        .send({ email: "other@other.org", password: PASSWORD })
        .expect(200);
      const otherToken = otherLogin.body.accessToken as string;

      // Own list is scoped to own tenant.
      const list = await otherApi
        .get("/api/v1/projects")
        .set("Authorization", `Bearer ${otherToken}`)
        .expect(200);
      expect(list.body.total).toBe(1);
      expect(list.body.items[0].code).toBe("OWN");

      // Tenant-1 resources are invisible to tenant-2 (404, not 403).
      await otherApi
        .get(`/api/v1/projects/${state.projectId}`)
        .set("Authorization", `Bearer ${otherToken}`)
        .expect(404);
      await otherApi
        .post("/api/v1/environments")
        .set("Authorization", `Bearer ${otherToken}`)
        .send({ projectId: state.projectId, name: "Sneaky", kind: "DEVELOPMENT" })
        .expect(404);

      // The first tenant still sees exactly its own data.
      const own = await api.get("/api/v1/projects").set(auth()).expect(200);
      expect(own.body.total).toBe(1);
      expect(own.body.items[0].code).toBe("PAY");
    });

    it("returns 404 for unknown API routes", async () => {
      const res = await api.get("/api/v1/definitely-not-a-route").set(auth()).expect(404);
      expect(res.body.error.code).toBe("NOT_FOUND");
    });
  });
});
