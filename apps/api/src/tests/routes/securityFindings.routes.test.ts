import request from "supertest";
import { beforeAll, describe, expect, it } from "vitest";
import type { Express } from "express";
import { ScannerFinding } from "@premortem/connectors";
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
 * Security findings API (B3): read endpoints for the Security Command Center
 * plus audited lifecycle transitions. Findings arrive only through ingestion
 * (the scan-ingestion worker path); there is no create route. Everything is
 * tenant-scoped, requires security:read, and PATCH additionally requires
 * security:write. dedupKey is internal bookkeeping and must never leak.
 */
describe("Security findings API (B3)", () => {
  let db: Db;
  let app: Express;
  let services: AppServices;
  let api: ReturnType<typeof agent>;
  let tenantId = "";
  const state = {
    accessToken: "",
    csrfToken: "",
    developerToken: "",
    findingId: "",
    scanId: "",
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

    // Seed a COMPLETED scan whose findings were ingested by the worker path.
    const scan = await db.securityScans.create({
      tenantId,
      scanner: "TRIVY",
      repository: "hemas/payments",
      branch: "main",
      commitSha: "abc123def456",
      trigger: "MANUAL",
      status: "COMPLETED",
      outcome: "COMPLETED",
      findingsCount: 2,
      severityCounts: { HIGH: 1, CRITICAL: 1 },
    });
    state.scanId = scan.id;
    const findings: ScannerFinding[] = [
      { ruleId: "CVE-2024-1234", severity: "HIGH", filePath: "package.json", message: "vuln" },
      { ruleId: "CVE-2024-5678", severity: "CRITICAL", filePath: "yarn.lock", message: "vuln" },
    ];
    await services.securityFindings.ingest(tenantId, scan.id, findings);
    const listed = await services.securityFindings.list(
      tenantId,
      { skip: 0, limit: 10 },
      {},
    );
    state.findingId = listed.items[0].id;
  });

  describe("GET /api/v1/security/overview", () => {
    it("returns dashboard metrics for the tenant", async () => {
      const res = await api.get("/api/v1/security/overview").set(auth()).expect(200);
      expect(res.body).toEqual({
        totalFindings: 2,
        openFindings: 2,
        bySeverity: { HIGH: 1, CRITICAL: 1 },
        byStatus: { OPEN: 2 },
        byScanner: { TRIVY: 2 },
        byRepository: { "hemas/payments": 2 },
        recentResolved: 0,
        recentScans: 1,
        activeScans: 0,
        products: 0,
        engagements: 0,
      });
    });

    it("is denied to unauthenticated callers but allowed with security:read", async () => {
      await request(app).get("/api/v1/security/overview").expect(401);
      await api.get("/api/v1/security/overview").set(developerAuth()).expect(200);
    });
  });

  describe("GET /api/v1/security/findings", () => {
    it("lists tenant findings without exposing the dedup key", async () => {
      const res = await api.get("/api/v1/security/findings").set(auth()).expect(200);
      expect(res.body.total).toBe(2);
      expect(res.body.page).toBe(1);
      expect(res.body.pageSize).toBeGreaterThan(0);
      for (const item of res.body.items as Record<string, unknown>[]) {
        expect(item).not.toHaveProperty("dedupKey");
        expect(item).not.toHaveProperty("tenantId");
        expect(item.scanId).toBe(state.scanId);
      }
    });

    it("honors filters and validates them", async () => {
      const critical = await api
        .get("/api/v1/security/findings?severity=CRITICAL")
        .set(auth())
        .expect(200);
      expect(critical.body.total).toBe(1);
      expect(critical.body.items[0].ruleId).toBe("CVE-2024-5678");

      const byScan = await api
        .get(`/api/v1/security/findings?scanId=${state.scanId}`)
        .set(auth())
        .expect(200);
      expect(byScan.body.total).toBe(2);

      await api.get("/api/v1/security/findings?severity=EXPLODING").set(auth()).expect(400);
      await api.get("/api/v1/security/findings?status=IGNORED").set(auth()).expect(400);
    });

    it("is denied to unauthenticated callers but allowed with security:read", async () => {
      await request(app).get("/api/v1/security/findings").expect(401);
      await api.get("/api/v1/security/findings").set(developerAuth()).expect(200);
    });
  });

  describe("GET /api/v1/security/findings/:findingId", () => {
    it("returns a tenant-scoped finding DTO", async () => {
      const res = await api
        .get(`/api/v1/security/findings/${state.findingId}`)
        .set(auth())
        .expect(200);
      expect(res.body.id).toBe(state.findingId);
      expect(res.body.status).toBe("OPEN");
      expect(res.body).not.toHaveProperty("dedupKey");
    });

    it("returns 404 for findings owned by another tenant", async () => {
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

      await api.get(`/api/v1/security/findings/${state.findingId}`).set(otherAuth).expect(404);
    });

    it("returns 404 for unknown finding ids", async () => {
      await api.get("/api/v1/security/findings/nope").set(auth()).expect(404);
    });
  });

  describe("PATCH /api/v1/security/findings/:findingId", () => {
    it("transitions the lifecycle status and audits the change", async () => {
      const res = await api
        .patch(`/api/v1/security/findings/${state.findingId}`)
        .set(auth())
        .send({ status: "CONFIRMED" })
        .expect(200);
      expect(res.body.status).toBe("CONFIRMED");

      const { items } = await db.auditLogs.list(
        tenantId,
        { skip: 0, limit: 10 },
        { action: "security.finding.updated" },
      );
      expect(items).toHaveLength(1);
      expect(items[0].resourceId).toBe(state.findingId);
      expect(items[0].metadata).toEqual({ status: "CONFIRMED" });
    });

    it("requires security:write, rejects unknown statuses and unknown ids", async () => {
      await api
        .patch(`/api/v1/security/findings/${state.findingId}`)
        .set(developerAuth())
        .send({ status: "FIXED" })
        .expect(403);

      await api
        .patch(`/api/v1/security/findings/${state.findingId}`)
        .set(auth())
        .send({ status: "IGNORED" })
        .expect(400);

      await api
        .patch("/api/v1/security/findings/nope")
        .set(auth())
        .send({ status: "FIXED" })
        .expect(404);
    });
  });

  describe("Risk acceptance workflow (Part B)", () => {
    let riskFindingId = "";
    let approverAuth: Record<string, string>;

    beforeAll(async () => {
      // A second SECURITY_ENGINEER acts as the approver (no self-approval).
      const approver = await db.users.create({
        email: "approver@test.org",
        passwordHash: await hashPassword(PASSWORD),
        name: "Approver User",
        status: "ACTIVE",
      });
      await db.memberships.create({
        userId: approver.id,
        tenantId,
        role: "SECURITY_ENGINEER",
      });
      const login = await api
        .post("/api/v1/auth/login")
        .send({ email: "approver@test.org", password: PASSWORD })
        .expect(200);
      approverAuth = { Authorization: `Bearer ${login.body.accessToken}` };

      // Fresh finding via a new scan so earlier lifecycle tests do not leak.
      const scan = await db.securityScans.create({
        tenantId,
        scanner: "TRIVY",
        repository: "hemas/payments",
        branch: "main",
        commitSha: "abc123def456",
        trigger: "MANUAL",
        status: "COMPLETED",
        outcome: "COMPLETED",
        findingsCount: 1,
        severityCounts: { HIGH: 1 },
      });
      const findings: ScannerFinding[] = [
        { ruleId: "CVE-2024-4321", severity: "HIGH", filePath: "src/x.ts", message: "vuln" },
      ];
      await services.securityFindings.ingest(tenantId, scan.id, findings);
      const listed = await services.securityFindings.list(
        tenantId,
        { skip: 0, limit: 10 },
        { scanId: scan.id },
      );
      riskFindingId = listed.items[0].id;
    });

    it("requests a risk acceptance and keeps the finding open until approval", async () => {
      const expiresAt = new Date(Date.now() + 90 * 24 * 60 * 60 * 1000).toISOString();
      const res = await api
        .post(`/api/v1/security/findings/${riskFindingId}/risk-acceptance`)
        .set(auth())
        .send({ status: "WONT_FIX", reason: "Accepted business risk", expiresAt })
        .expect(201);
      expect(res.body.status).toBe("OPEN");
      expect(res.body.riskAcceptance.status).toBe("PENDING_APPROVAL");
      expect(res.body.riskAcceptance.requestedStatus).toBe("WONT_FIX");
    });

    it("requires security:write and rejects self-approval", async () => {
      await api
        .post(`/api/v1/security/findings/${riskFindingId}/risk-acceptance/decision`)
        .set(developerAuth())
        .send({ decision: "APPROVE" })
        .expect(403);
      await api
        .post(`/api/v1/security/findings/${riskFindingId}/risk-acceptance/decision`)
        .set(auth()) // the requester — self-approval is forbidden
        .send({ decision: "APPROVE" })
        .expect(400);
    });

    it("approves the acceptance, moves to WONT_FIX and records the expiry", async () => {
      const res = await api
        .post(`/api/v1/security/findings/${riskFindingId}/risk-acceptance/decision`)
        .set(approverAuth)
        .send({ decision: "APPROVE", note: "Approved for Q4" })
        .expect(200);
      expect(res.body.status).toBe("WONT_FIX");
      expect(res.body.riskAcceptance.status).toBe("APPROVED");
      expect(res.body.acceptedRiskExpiresAt).not.toBeNull();
      expect(res.body.history.some((h: { action: string }) => h.action === "RISK_ACCEPTANCE_APPROVED")).toBe(true);

      const { items } = await db.auditLogs.list(
        tenantId,
        { skip: 0, limit: 10 },
        { action: "security.finding.risk_acceptance_approved" },
      );
      expect(items).toHaveLength(1);
      expect(items[0].resourceId).toBe(riskFindingId);
    });

    it("rejects a direct PATCH into accepted-risk statuses", async () => {
      await api
        .patch(`/api/v1/security/findings/${riskFindingId}`)
        .set(auth())
        .send({ status: "FALSE_POSITIVE" })
        .expect(400);
    });
  });
});
