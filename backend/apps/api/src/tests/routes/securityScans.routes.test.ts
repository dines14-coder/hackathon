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
 * Security scan API (B2): creating a scan persists a PENDING record and
 * enqueues work for an isolated scan worker — the API process never executes
 * scanner binaries. DTOs carry counts only; finding contents flow through
 * the findings API (B3). The scan worker is never started in these tests, so
 * worker execution itself is covered by the worker processor unit tests.
 */
describe("Security scans API (B2)", () => {
  let db: Db;
  let app: Express;
  let services: AppServices;
  let api: ReturnType<typeof agent>;
  let tenantId = "";
  const enqueued: { queue: string; data: Record<string, unknown> }[] = [];
  const state = {
    accessToken: "",
    csrfToken: "",
    developerToken: "",
    scanId: "",
  };

  const auth = () => ({ Authorization: `Bearer ${state.accessToken}` });
  const developerAuth = () => ({ Authorization: `Bearer ${state.developerToken}` });

  const createScan = (body: Record<string, unknown>) =>
    api.post("/api/v1/security/scans").set(auth()).send(body);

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

    // A DEVELOPER has security:read but not security:write — used for RBAC.
    const dev = await db.users.create({
      email: "dev@test.org",
      passwordHash: await hashPassword(PASSWORD),
      name: "Dev User",
      status: "ACTIVE",
    });
    await db.memberships.create({ userId: dev.id, tenantId, role: "DEVELOPER" });
    const login = await api
      .post("/api/v1/auth/login")
      .send({ email: "dev@test.org", password: PASSWORD })
      .expect(200);
    state.developerToken = login.body.accessToken as string;
  });

  describe("POST /api/v1/security/scans", () => {
    it("creates a PENDING scan, enqueues a security-scans job and audits the request", async () => {
      const res = await createScan({
        scanner: "TRIVY",
        repository: "hemas/payments",
        branch: "main",
        commitSha: "abc123def456",
        trigger: "MANUAL",
      }).expect(201);
      const body = res.body as Record<string, unknown>;
      expect(body.status).toBe("PENDING");
      expect(body.scanner).toBe("TRIVY");
      expect(body.scannerName).toBe("Trivy");
      expect(body.repository).toBe("hemas/payments");
      expect(body.branch).toBe("main");
      expect(body.commitSha).toBe("abc123def456");
      expect(body.findingsCount).toBe(0);
      expect(body).not.toHaveProperty("findings");
      state.scanId = body.id as string;

      expect(enqueued.at(-1)).toEqual({
        queue: "security-scans",
        data: { scanId: state.scanId, tenantId },
      });

      const { items } = await db.auditLogs.list(
        tenantId,
        { skip: 0, limit: 10 },
        { action: "security.scan.requested" },
      );
      expect(items).toHaveLength(1);
      expect(items[0].resourceId).toBe(state.scanId);
    });

    it("rejects unknown scanners", async () => {
      await createScan({ scanner: "NUCLEI", repository: "hemas/payments" }).expect(400);
    });

    it("rejects repositories that are not owner/name pairs (SSRF guard)", async () => {
      await createScan({ scanner: "TRIVY", repository: "hemas" }).expect(400);
      await createScan({ scanner: "TRIVY", repository: "https://evil.example/x.git" }).expect(400);
      await createScan({ scanner: "TRIVY", repository: "foo; rm -rf" }).expect(400);
      await createScan({ scanner: "TRIVY", repository: "a b/c" }).expect(400);
    });

    it("rejects malformed branches and commit SHAs", async () => {
      await createScan({
        scanner: "TRIVY",
        repository: "hemas/payments",
        branch: "main\ninjected",
      }).expect(400);
      await createScan({
        scanner: "TRIVY",
        repository: "hemas/payments",
        commitSha: "abc",
      }).expect(400);
      await createScan({
        scanner: "TRIVY",
        repository: "hemas/payments",
        commitSha: "zzzzzzzz",
      }).expect(400);
    });

    it("returns 404 for an unknown project", async () => {
      await createScan({
        scanner: "TRIVY",
        repository: "hemas/payments",
        projectId: "missing-project",
      }).expect(404);
    });

    it("is denied to unauthenticated callers and roles without security:write", async () => {
      await request(app)
        .post("/api/v1/security/scans")
        .send({ scanner: "TRIVY", repository: "hemas/payments" })
        .expect(401);
      await api
        .post("/api/v1/security/scans")
        .set(developerAuth())
        .send({ scanner: "TRIVY", repository: "hemas/payments" })
        .expect(403);
    });
  });

  describe("GET /api/v1/security/scans", () => {
    it("lists scans with counts only and honors filters", async () => {
      await createScan({ scanner: "GITLEAKS", repository: "hemas/web", trigger: "COMMIT" }).expect(201);

      const all = await api
        .get("/api/v1/security/scans")
        .set(auth())
        .expect(200);
      expect(all.body.total).toBe(2);
      expect(all.body.items).toHaveLength(2);
      for (const item of all.body.items as Record<string, unknown>[]) {
        expect(item).not.toHaveProperty("findings");
        expect(item).toHaveProperty("findingsCount");
      }

      const trivyOnly = await api
        .get("/api/v1/security/scans?scanner=TRIVY")
        .set(auth())
        .expect(200);
      expect(trivyOnly.body.total).toBe(1);
      expect(trivyOnly.body.items[0].scanner).toBe("TRIVY");

      const pendingOnly = await api
        .get("/api/v1/security/scans?status=PENDING")
        .set(auth())
        .expect(200);
      expect(pendingOnly.body.total).toBe(2);
    });

    it("is denied to unauthenticated callers but allowed with security:read", async () => {
      await request(app).get("/api/v1/security/scans").expect(401);
      await api.get("/api/v1/security/scans").set(developerAuth()).expect(200);
    });
  });

  describe("GET /api/v1/security/scans/:scanId", () => {
    it("returns a tenant-scoped scan DTO", async () => {
      const res = await api
        .get(`/api/v1/security/scans/${state.scanId}`)
        .set(auth())
        .expect(200);
      expect(res.body.id).toBe(state.scanId);
      expect(res.body.scanner).toBe("TRIVY");
      expect(res.body).not.toHaveProperty("findings");
    });

    it("returns 404 for scans owned by another tenant", async () => {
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
      const otherAuth = { Authorization: `Bearer ${login.body.accessToken}` };

      await api.get(`/api/v1/security/scans/${state.scanId}`).set(otherAuth).expect(404);
    });

    it("returns 404 for unknown scan ids", async () => {
      await api.get("/api/v1/security/scans/nope").set(auth()).expect(404);
    });
  });
});
