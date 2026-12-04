import request from "supertest";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import type { Express } from "express";
import { ScanSeverity, ScannerKind } from "@premortem/shared";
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
 * Security policy CRUD + release-gate evaluation API (B6).
 *
 * Evaluation is deterministic and server-side: verdicts come only from
 * persisted scan records and open findings, and the worst verdict across
 * applicable rules always wins. The route returns the same evaluation the
 * DEPLOYMENT pipeline stage enforces — nothing here lets a client self-attest
 * a PASS.
 */
describe("Security policies API (B6)", () => {
  let db: Db;
  let app: Express;
  let api: ReturnType<typeof agent>;
  let tenantId = "";
  let projectId = "";
  const state = {
    accessToken: "",
    developerToken: "",
  };

  const auth = () => ({ Authorization: `Bearer ${state.accessToken}` });
  const developerAuth = () => ({ Authorization: `Bearer ${state.developerToken}` });

  const createPolicy = (body: Record<string, unknown>) =>
    api.post("/api/v1/security/policies").set(auth()).send(body);
  const evaluateGate = (body: Record<string, unknown>) =>
    api.post("/api/v1/security/gates/evaluate").set(auth()).send(body);

  // Tenant-level policies apply to EVERY gate evaluation, so every scenario
  // must start from a clean slate. Tests remove their policies explicitly
  // where they need to assert a clean slate mid-test; this sweep catches
  // anything leaked by a failing assertion, so one failure cannot poison
  // every later test.
  afterEach(async () => {
    const res = await api.get("/api/v1/security/policies?pageSize=100").set(auth());
    const items = (res.body?.items ?? []) as { id: string }[];
    for (const item of items) await db.securityPolicies.delete(item.id);
  });

  const seedScan = (opts: {
    scanner: ScannerKind;
    repository: string;
    status: "COMPLETED" | "FAILED" | "TIMED_OUT";
    truncated?: boolean;
    branch?: string;
    commitSha?: string;
    findingsCount?: number;
    findingsIngestedAt?: Date;
  }) =>
    db.securityScans.create({
      tenantId,
      scanner: opts.scanner,
      repository: opts.repository,
      branch: opts.branch,
      commitSha: opts.commitSha,
      trigger: "PIPELINE_STAGE",
      status: opts.status,
      outcome: opts.status === "COMPLETED" ? "COMPLETED" : opts.status,
      truncated: opts.truncated ?? false,
      findingsCount: opts.findingsCount,
      findingsIngestedAt: opts.findingsIngestedAt,
    });

  const seedFindings = (
    repository: string,
    items: { scanner: ScannerKind; severity: ScanSeverity; ruleId: string }[],
  ) =>
    db.securityFindings.upsertMany(
      items.map((f, i) => ({
        tenantId,
        scanId: "scan_seed",
        dedupKey: `seed:${repository}:${f.ruleId}:${i}`,
        scanner: f.scanner,
        ruleId: f.ruleId,
        severity: f.severity,
        repository,
        message: "seeded finding",
      })),
    );

  beforeAll(async () => {
    db = createFakeDb();
    const created = createApp({ db, config: testConfig() });
    app = created.app;
    api = agent(app);

    const res = await api
      .post("/api/v1/auth/register")
      .send({ name: "Admin User", email: "admin@test.org", password: PASSWORD })
      .expect(201);
    state.accessToken = res.body.accessToken as string;
    tenantId = (res.body.tenants as { id: string }[])[0].id;

    const project = await db.projects.create({
      tenantId,
      code: "PAY",
      name: "Payments",
      techStack: [],
      criticality: "MEDIUM",
      status: "ACTIVE",
    });
    projectId = project.id;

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

  describe("POST /api/v1/security/policies", () => {
    it("creates a policy and audits the action", async () => {
      const res = await createPolicy({
        name: "Payments release policy",
        description: "Project-scoped release policy",
        projectId,
        rules: [{ type: "MAX_FINDINGS", severity: "CRITICAL", limit: 0 }],
      }).expect(201);
      expect(res.body.id).toBeTruthy();
      expect(res.body.name).toBe("Payments release policy");
      expect(res.body.projectId).toBe(projectId);
      expect(res.body.rules).toEqual([
        { type: "MAX_FINDINGS", severity: "CRITICAL", limit: 0 },
      ]);
      expect(res.body.enabled).toBe(true);

      const { items } = await db.auditLogs.list(
        tenantId,
        { skip: 0, limit: 10 },
        { action: "security.policy.created" },
      );
      expect(items).toHaveLength(1);
      expect(items[0].resourceId).toBe(res.body.id);
    });

    it("rejects empty rules", async () => {
      await createPolicy({ name: "Empty", rules: [] }).expect(400);
    });

    it("rejects malformed rules", async () => {
      await createPolicy({
        name: "Bad type",
        rules: [{ type: "NOT_A_RULE" }],
      }).expect(400);
      await createPolicy({
        name: "Bad severity",
        rules: [{ type: "MAX_FINDINGS", severity: "UNKNOWN", limit: 1 }],
      }).expect(400);
      await createPolicy({
        name: "Bad limit",
        rules: [{ type: "MAX_FINDINGS", severity: "HIGH", limit: -1 }],
      }).expect(400);
      await createPolicy({
        name: "Bad require",
        rules: [{ type: "REQUIRE_SCAN", scanner: "NUCLEI" }],
      }).expect(400);
    });

    it("returns 404 for an unknown project", async () => {
      await createPolicy({
        name: "Ghost",
        projectId: "missing-project",
        rules: [{ type: "BLOCK_SECRET" }],
      }).expect(404);
    });

    it("is denied to unauthenticated callers and roles without security:write", async () => {
      await request(app)
        .post("/api/v1/security/policies")
        .send({ name: "Nope", rules: [{ type: "BLOCK_SECRET" }] })
        .expect(401);
      await api
        .post("/api/v1/security/policies")
        .set(developerAuth())
        .send({ name: "Nope", rules: [{ type: "BLOCK_SECRET" }] })
        .expect(403);
    });
  });

  describe("policy lifecycle (GET/PATCH/DELETE)", () => {
    it("lists policies with filters", async () => {
      await createPolicy({
        name: "Payments release policy",
        projectId,
        rules: [{ type: "MAX_FINDINGS", severity: "CRITICAL", limit: 0 }],
      }).expect(201);
      await createPolicy({
        name: "Tenant-wide scan gate",
        rules: [{ type: "REQUIRE_SCAN", scanner: "SEMGREP_SAST" }],
      }).expect(201);

      const all = await api.get("/api/v1/security/policies").set(auth()).expect(200);
      expect(all.body.total).toBe(2);

      const projectOnly = await api
        .get(`/api/v1/security/policies?projectId=${projectId}`)
        .set(auth())
        .expect(200);
      expect(projectOnly.body.total).toBe(1);
      expect(projectOnly.body.items[0].projectId).toBe(projectId);
    });

    it("returns a policy and 404s unknown ids", async () => {
      const created = await createPolicy({
        name: "Lookup me",
        rules: [{ type: "BLOCK_SECRET" }],
      }).expect(201);
      const res = await api
        .get(`/api/v1/security/policies/${created.body.id}`)
        .set(auth())
        .expect(200);
      expect(res.body.name).toBe("Lookup me");
      await api.get("/api/v1/security/policies/nope").set(auth()).expect(404);
    });

    it("isolates policies between tenants (get, patch, delete and gate)", async () => {
      const created = await createPolicy({
        name: "Tenant A policy",
        rules: [{ type: "BLOCK_SECRET" }],
      }).expect(201);

      const tenant2 = await db.tenants.create({ name: "Other Org", slug: "other-pols" });
      const other = await db.users.create({
        email: "other-pol@test.org",
        passwordHash: await hashPassword(PASSWORD),
        name: "Other Admin",
        status: "ACTIVE",
      });
      await db.memberships.create({
        userId: other.id,
        tenantId: tenant2.id,
        role: "SUPER_ADMIN",
      });
      const login = await api
        .post("/api/v1/auth/login")
        .send({ email: "other-pol@test.org", password: PASSWORD })
        .expect(200);
      const otherAuth = { Authorization: `Bearer ${login.body.accessToken}` };

      const policyId = created.body.id as string;
      await api.get(`/api/v1/security/policies/${policyId}`).set(otherAuth).expect(404);
      await api
        .patch(`/api/v1/security/policies/${policyId}`)
        .set(otherAuth)
        .send({ name: "Hijacked" })
        .expect(404);
      await api.delete(`/api/v1/security/policies/${policyId}`).set(otherAuth).expect(404);

      // Tenant B's gate evaluation must never consider tenant A's policies:
      // no applicable policy → fail-closed INSUFFICIENT_EVIDENCE, not PASS.
      const res = await api
        .post("/api/v1/security/gates/evaluate")
        .set(otherAuth)
        .send({ repository: "hemas/x" })
        .expect(200);
      expect(res.body.verdict).toBe("INSUFFICIENT_EVIDENCE");
      expect(res.body.checks).toEqual([]);
    });

    it("updates a policy and audits the action", async () => {
      const created = await createPolicy({
        name: "To disable",
        rules: [{ type: "BLOCK_SECRET" }],
      }).expect(201);
      const res = await api
        .patch(`/api/v1/security/policies/${created.body.id}`)
        .set(auth())
        .send({ enabled: false, name: "Disabled policy" })
        .expect(200);
      expect(res.body.enabled).toBe(false);
      expect(res.body.name).toBe("Disabled policy");

      const { items } = await db.auditLogs.list(
        tenantId,
        { skip: 0, limit: 10 },
        { action: "security.policy.updated" },
      );
      expect(items[0].resourceId).toBe(created.body.id);
    });

    it("deletes a policy and audits the action", async () => {
      const created = await createPolicy({
        name: "To delete",
        rules: [{ type: "BLOCK_SECRET" }],
      }).expect(201);
      await api
        .delete(`/api/v1/security/policies/${created.body.id}`)
        .set(auth())
        .expect(204);
      await api
        .get(`/api/v1/security/policies/${created.body.id}`)
        .set(auth())
        .expect(404);

      const { items } = await db.auditLogs.list(
        tenantId,
        { skip: 0, limit: 10 },
        { action: "security.policy.deleted" },
      );
      expect(items[0].resourceId).toBe(created.body.id);
    });
  });

  describe("POST /api/v1/security/gates/evaluate", () => {
    it("fails closed with INSUFFICIENT_EVIDENCE when no policies apply", async () => {
      const res = await evaluateGate({ repository: "hemas/fresh" }).expect(200);
      // Gap 4: a gate can never PASS without evaluated evidence — no
      // applicable policy is a fail-closed INSUFFICIENT_EVIDENCE.
      expect(res.body.verdict).toBe("INSUFFICIENT_EVIDENCE");
      expect(res.body.checks).toEqual([]);
      expect(typeof res.body.summary).toBe("string");
    });

    it("treats a missing mandatory scan as INSUFFICIENT_EVIDENCE, never PASS", async () => {
      const policy = await createPolicy({
        name: "SAST gate",
        rules: [{ type: "REQUIRE_SCAN", scanner: "SEMGREP_SAST" }],
      }).expect(201);
      const res = await evaluateGate({ repository: "hemas/gate-a" }).expect(200);
      expect(res.body.verdict).toBe("INSUFFICIENT_EVIDENCE");
      expect(res.body.checks).toHaveLength(1);
      expect(res.body.checks[0].rule).toEqual({
        type: "REQUIRE_SCAN",
        scanner: "SEMGREP_SAST",
      });
      expect(res.body.checks[0].verdict).toBe("INSUFFICIENT_EVIDENCE");

      const { items } = await db.auditLogs.list(
        tenantId,
        { skip: 0, limit: 10 },
        { action: "security.gate.evaluated" },
      );
      expect(items[0].resourceId).toBe("hemas/gate-a");

      await db.securityPolicies.delete(policy.body.id as string);
    });

    it("passes REQUIRE_SCAN on a completed untruncated scan", async () => {
      const policy = await createPolicy({
        name: "SAST gate b",
        rules: [{ type: "REQUIRE_SCAN", scanner: "SEMGREP_SAST" }],
      }).expect(201);
      await seedScan({
        scanner: "SEMGREP_SAST",
        repository: "hemas/gate-b",
        status: "COMPLETED",
      });
      const res = await evaluateGate({ repository: "hemas/gate-b" }).expect(200);
      expect(res.body.verdict).toBe("PASS");
      await db.securityPolicies.delete(policy.body.id as string);
    });

    it("treats a completed scan with un-ingested findings as INSUFFICIENT_EVIDENCE", async () => {
      const policy = await createPolicy({
        name: "SAST gate b2",
        rules: [{ type: "REQUIRE_SCAN", scanner: "SEMGREP_SAST" }],
      }).expect(201);
      // Gap 4: a completed scan whose findings were never ingested cannot
      // serve as gate evidence — the open-findings view it feeds would
      // silently understate the repository's risk.
      const scan = await seedScan({
        scanner: "SEMGREP_SAST",
        repository: "hemas/gate-b2",
        status: "COMPLETED",
        findingsCount: 3,
      });
      const blocked = await evaluateGate({ repository: "hemas/gate-b2" }).expect(200);
      expect(blocked.body.verdict).toBe("INSUFFICIENT_EVIDENCE");
      expect(blocked.body.checks[0].verdict).toBe("INSUFFICIENT_EVIDENCE");

      // Control: once ingestion is recorded the same scan is valid evidence.
      await db.securityScans.update(scan.id, { findingsIngestedAt: new Date() });
      const allowed = await evaluateGate({ repository: "hemas/gate-b2" }).expect(200);
      expect(allowed.body.verdict).toBe("PASS");
      await db.securityPolicies.delete(policy.body.id as string);
    });

    it("treats truncated, failed and timed-out scans as INSUFFICIENT_EVIDENCE", async () => {
      const ids: string[] = [];
      for (const repo of ["hemas/gate-c1", "hemas/gate-c2", "hemas/gate-c3"]) {
        const policy = await createPolicy({
          name: `SAST gate ${repo}`,
          rules: [{ type: "REQUIRE_SCAN", scanner: "TRIVY" }],
        }).expect(201);
        ids.push(policy.body.id as string);
      }
      await seedScan({
        scanner: "TRIVY",
        repository: "hemas/gate-c1",
        status: "COMPLETED",
        truncated: true,
      });
      await seedScan({ scanner: "TRIVY", repository: "hemas/gate-c2", status: "FAILED" });
      await seedScan({ scanner: "TRIVY", repository: "hemas/gate-c3", status: "TIMED_OUT" });

      for (const repo of ["hemas/gate-c1", "hemas/gate-c2", "hemas/gate-c3"]) {
        const res = await evaluateGate({ repository: repo }).expect(200);
        expect(res.body.verdict).toBe("INSUFFICIENT_EVIDENCE");
      }
      for (const id of ids) await db.securityPolicies.delete(id);
    });

    it("blocks when open findings exceed the configured threshold", async () => {
      const policy = await createPolicy({
        name: "Critical cap",
        rules: [{ type: "MAX_FINDINGS", severity: "CRITICAL", limit: 1 }],
      }).expect(201);
      await seedFindings("hemas/gate-d", [
        { scanner: "SEMGREP_SAST", severity: "CRITICAL", ruleId: "r1" },
        { scanner: "SEMGREP_SAST", severity: "CRITICAL", ruleId: "r2" },
      ]);
      const res = await evaluateGate({ repository: "hemas/gate-d" }).expect(200);
      expect(res.body.verdict).toBe("BLOCK");
      expect(res.body.checks[0].detail).toContain("exceed the limit");
      await db.securityPolicies.delete(policy.body.id as string);
    });

    it("counts only open findings and respects severity thresholds", async () => {
      const policy = await createPolicy({
        name: "High cap",
        rules: [{ type: "MAX_FINDINGS", severity: "HIGH", limit: 2 }],
      }).expect(201);
      // Two HIGH but one is FIXED — still under the limit; LOWs ignored.
      await seedFindings("hemas/gate-e", [
        { scanner: "SEMGREP_SAST", severity: "HIGH", ruleId: "h1" },
        { scanner: "SEMGREP_SAST", severity: "HIGH", ruleId: "h2" },
        { scanner: "TRIVY", severity: "LOW", ruleId: "l1" },
      ]);
      const highs = (
        await db.securityFindings.list(
          tenantId,
          { skip: 0, limit: 100 },
          { severity: "HIGH" },
        )
      ).items;
      const target = highs.find((f) => f.repository === "hemas/gate-e");
      expect(target).toBeDefined();
      await db.securityFindings.updateStatus(target!.id, "FIXED");

      const res = await evaluateGate({ repository: "hemas/gate-e" }).expect(200);
      expect(res.body.verdict).toBe("PASS");
      expect(res.body.checks[0].detail).toContain("(limit 2)");
      await db.securityPolicies.delete(policy.body.id as string);
    });

    it("blocks on open GITLEAKS findings", async () => {
      const policy = await createPolicy({
        name: "Secret gate",
        rules: [{ type: "BLOCK_SECRET" }],
      }).expect(201);
      await seedFindings("hemas/gate-f", [
        { scanner: "GITLEAKS", severity: "CRITICAL", ruleId: "aws-key" },
      ]);
      const res = await evaluateGate({ repository: "hemas/gate-f" }).expect(200);
      expect(res.body.verdict).toBe("BLOCK");
      expect(res.body.checks[0].detail).toContain("GITLEAKS");
      await db.securityPolicies.delete(policy.body.id as string);
    });

    it("applies project-scoped policies only when the project matches", async () => {
      const policy = await createPolicy({
        name: "Project secret gate",
        projectId,
        rules: [{ type: "BLOCK_SECRET" }],
      }).expect(201);
      await seedFindings("hemas/gate-g", [
        { scanner: "GITLEAKS", severity: "CRITICAL", ruleId: "aws-key-2" },
      ]);

      const withProject = await evaluateGate({
        repository: "hemas/gate-g",
        projectId,
      }).expect(200);
      expect(withProject.body.verdict).toBe("BLOCK");

      const otherProject = await evaluateGate({
        repository: "hemas/gate-g",
        projectId: "some-other-project",
      }).expect(200);
      // No policy applies to this project — fail closed, never PASS.
      expect(otherProject.body.verdict).toBe("INSUFFICIENT_EVIDENCE");
      await db.securityPolicies.delete(policy.body.id as string);
    });

    it("ignores disabled policies", async () => {
      const policy = await createPolicy({
        name: "Disabled gate",
        enabled: false,
        rules: [{ type: "REQUIRE_SCAN", scanner: "SEMGREP_SAST" }],
      }).expect(201);
      const res = await evaluateGate({ repository: "hemas/gate-h" }).expect(200);
      // Disabled policies contribute no checks — and no evidence means the
      // gate fails closed instead of passing.
      expect(res.body.verdict).toBe("INSUFFICIENT_EVIDENCE");
      expect(res.body.checks).toEqual([]);
      await db.securityPolicies.delete(policy.body.id as string);
    });

    it("lets the worst verdict win across rules", async () => {
      const policy = await createPolicy({
        name: "Scan + cap",
        rules: [
          { type: "REQUIRE_SCAN", scanner: "SEMGREP_SAST" },
          { type: "MAX_FINDINGS", severity: "CRITICAL", limit: 0 },
        ],
      }).expect(201);
      await seedFindings("hemas/gate-i", [
        { scanner: "SEMGREP_SAST", severity: "CRITICAL", ruleId: "c1" },
      ]);
      const res = await evaluateGate({ repository: "hemas/gate-i" }).expect(200);
      expect(res.body.verdict).toBe("BLOCK");
      expect(res.body.checks).toHaveLength(2);
      await db.securityPolicies.delete(policy.body.id as string);
    });

    it("rejects malformed evaluation requests", async () => {
      await evaluateGate({ repository: "not-owner-name" }).expect(400);
      await evaluateGate({ repository: "https://evil.example/x.git" }).expect(400);
      await evaluateGate({ repository: "hemas/ok", branch: "bad\nbranch" }).expect(400);
    });

    it("allows security:read but requires authentication", async () => {
      await request(app)
        .post("/api/v1/security/gates/evaluate")
        .send({ repository: "hemas/fresh" })
        .expect(401);
      await api
        .post("/api/v1/security/gates/evaluate")
        .set(developerAuth())
        .send({ repository: "hemas/fresh" })
        .expect(200);
    });
  });
});
