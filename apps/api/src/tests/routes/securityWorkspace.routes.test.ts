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
 * Part B — Security Workspace API: products, engagements and the snapshot
 * report. Verifies tenant scoping, RBAC (security:read vs security:write)
 * and that mutations are audited.
 */
describe("Security Workspace API (Part B)", () => {
  let db: Db;
  let app: Express;
  let services: AppServices;
  let api: ReturnType<typeof agent>;
  let tenantId = "";
  const state = {
    accessToken: "",
    developerToken: "",
    productId: "",
    engagementId: "",
  };

  const auth = () => ({ Authorization: `Bearer ${state.accessToken}` });
  const developerAuth = () => ({ Authorization: `Bearer ${state.developerToken}` });

  beforeAll(async () => {
    db = createFakeDb();
    const created = createApp({
      db,
      config: testConfig(),
      enqueue: async () => undefined,
    });
    app = created.app;
    services = created.services;
    api = agent(app);

    const res = await api
      .post("/api/v1/auth/register")
      .send({ name: "Admin User", email: "admin@test.org", password: PASSWORD })
      .expect(201);
    state.accessToken = res.body.accessToken as string;
    tenantId = (res.body.tenants as { id: string }[])[0].id;

    // DEVELOPER holds security:read but not security:write (RBAC checks).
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

  describe("products", () => {
    it("creates a product and exposes it with roll-ups", async () => {
      const res = await api
        .post("/api/v1/security/products")
        .set(auth())
        .send({ name: "Payments API", repository: "hemas/payments", businessCriticality: "HIGH" })
        .expect(201);
      state.productId = res.body.id as string;
      expect(res.body.status).toBe("ACTIVE");
      expect(res.body.openFindings).toBe(0);
      expect(res.body.engagementCount).toBe(0);

      const got = await api
        .get(`/api/v1/security/products/${state.productId}`)
        .set(auth())
        .expect(200);
      expect(got.body.name).toBe("Payments API");
    });

    it("enforces RBAC: DEVELOPER may read but not write", async () => {
      await api
        .get("/api/v1/security/products")
        .set(developerAuth())
        .expect(200);
      await api
        .post("/api/v1/security/products")
        .set(developerAuth())
        .send({ name: "Forbidden" })
        .expect(403);
      await api
        .patch(`/api/v1/security/products/${state.productId}`)
        .set(developerAuth())
        .send({ name: "Hijacked" })
        .expect(403);
      await api
        .delete(`/api/v1/security/products/${state.productId}`)
        .set(developerAuth())
        .expect(403);
    });

    it("is tenant-scoped: another tenant cannot see or touch the product", async () => {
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

      await api
        .get(`/api/v1/security/products/${state.productId}`)
        .set(otherAuth)
        .expect(404);
      await api
        .patch(`/api/v1/security/products/${state.productId}`)
        .set(otherAuth)
        .send({ name: "Hijacked" })
        .expect(404);

      const list = await api.get("/api/v1/security/products").set(otherAuth).expect(200);
      expect(list.body.total).toBe(0);
    });

    it("validates inputs and unknown ids", async () => {
      await api
        .post("/api/v1/security/products")
        .set(auth())
        .send({ name: "" })
        .expect(400);
      await api
        .post("/api/v1/security/products")
        .set(auth())
        .send({ name: "X", repository: "https://evil.example.com/repo" })
        .expect(400);
      await api
        .get("/api/v1/security/products/nope")
        .set(auth())
        .expect(404);
    });
  });

  describe("engagements", () => {
    it("creates an engagement against the product and lists it by product", async () => {
      const res = await api
        .post("/api/v1/security/engagements")
        .set(auth())
        .send({ productId: state.productId, name: "Q4 assessment" })
        .expect(201);
      state.engagementId = res.body.id as string;
      expect(res.body.status).toBe("PLANNED");
      expect(res.body.repository).toBe("hemas/payments");

      const list = await api
        .get(`/api/v1/security/engagements?productId=${state.productId}`)
        .set(auth())
        .expect(200);
      expect(list.body.total).toBe(1);
      expect(list.body.items[0].id).toBe(state.engagementId);
    });

    it("rejects engagements against unknown or cross-tenant products", async () => {
      await api
        .post("/api/v1/security/engagements")
        .set(auth())
        .send({ productId: "missing", name: "X" })
        .expect(404);

      const other = await db.securityProducts.create({
        tenantId: "tenant-2",
        name: "Other product",
        businessCriticality: "LOW",
        tags: [],
        status: "ACTIVE",
      });
      await api
        .post("/api/v1/security/engagements")
        .set(auth())
        .send({ productId: other.id, name: "X" })
        .expect(404);
    });

    it("updates the engagement and blocks deletion once scans exist", async () => {
      const patched = await api
        .patch(`/api/v1/security/engagements/${state.engagementId}`)
        .set(auth())
        .send({ status: "ACTIVE" })
        .expect(200);
      expect(patched.body.status).toBe("ACTIVE");

      // A scan attached to the engagement pins it (referential integrity).
      const scan = await db.securityScans.create({
        tenantId,
        scanner: "TRIVY",
        repository: "hemas/payments",
        trigger: "MANUAL",
        status: "COMPLETED",
        outcome: "COMPLETED",
        engagementId: state.engagementId,
      });
      await services.securityScans.get(tenantId, scan.id);
      await api
        .delete(`/api/v1/security/engagements/${state.engagementId}`)
        .set(auth())
        .expect(400);
    });

    it("rejects an engagement lead outside the tenant", async () => {
      const outsider = await db.users.create({
        email: "outsider@test.org",
        passwordHash: await hashPassword(PASSWORD),
        name: "Outsider",
        status: "ACTIVE",
      });
      await api
        .post("/api/v1/security/engagements")
        .set(auth())
        .send({ productId: state.productId, name: "X", leadUserId: outsider.id })
        .expect(400);
    });
  });

  describe("report", () => {
    it("returns a persisted-data snapshot and requires security:read", async () => {
      await request(app).get("/api/v1/security/report").expect(401);

      const res = await api.get("/api/v1/security/report").set(auth()).expect(200);
      expect(res.body.products.total).toBe(1);
      expect(res.body.engagements.total).toBe(1);
      expect(res.body.findings.total).toBe(0);
      expect(res.body.scans.total).toBe(1);
      expect(typeof res.body.generatedAt).toBe("string");
      expect(typeof res.body.tenantName).toBe("string");
    });
  });

  describe("audit trail", () => {
    it("records product and engagement mutations", async () => {
      const { items } = await db.auditLogs.list(
        tenantId,
        { skip: 0, limit: 50 },
        {},
      );
      const actions = items.map((i) => i.action);
      expect(actions).toContain("security.product.created");
      expect(actions).toContain("security.engagement.created");
      expect(actions).toContain("security.engagement.updated");
    });
  });
});
