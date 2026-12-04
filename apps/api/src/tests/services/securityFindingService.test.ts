import { describe, expect, it, vi } from "vitest";
import { ScannerFinding } from "@premortem/connectors";
import { createLogger } from "../../logger";
import { AuditService } from "../../services/auditService";
import { SecurityFindingService } from "../../services/securityFindingService";
import { SecurityNotificationService } from "../../services/notificationService";
import { Db } from "../../repos";
import { createFakeDb } from "../helpers/fakeDb";

createLogger("error");

/**
 * Security finding service tests (B3): normalized ingestion with dedup,
 * idempotent re-delivery, honest status gates, lifecycle audit, overview
 * metrics and retention purge. The service is the single ingestion path —
 * the worker's scan-ingestion processor delegates here, so these rules apply
 * to both API and worker contexts.
 */
function makeService(
  db: Db,
  notifications?: SecurityNotificationService,
) {
  const audit = new AuditService(db);
  const service = new SecurityFindingService(db, audit, notifications);
  return { service, audit };
}

async function seedScan(
  db: Db,
  tenantId: string,
  status: "PENDING" | "COMPLETED" = "COMPLETED",
  scanner: "TRIVY" | "GITLEAKS" = "TRIVY",
) {
  return db.securityScans.create({
    tenantId,
    scanner,
    repository: "hemas/payments",
    branch: "main",
    commitSha: "abc123def456",
    trigger: "MANUAL",
    status,
    outcome: status === "COMPLETED" ? "COMPLETED" : undefined,
    findingsCount: 0,
    severityCounts: {},
  });
}

const findingA: ScannerFinding = {
  ruleId: "CVE-2024-1234",
  severity: "HIGH",
  filePath: "package.json",
  line: 12,
  message: "vulnerable dependency",
};
const findingB: ScannerFinding = {
  ruleId: "CVE-2024-5678",
  severity: "CRITICAL",
  filePath: "yarn.lock",
  line: 3,
  message: "vulnerable lockfile",
};

describe("SecurityFindingService.ingest", () => {
  it("ingests COMPLETED scan findings and records the scan marker", async () => {
    const db = createFakeDb();
    const { service } = makeService(db);
    const scan = await seedScan(db, "tenant-1");

    const result = await service.ingest("tenant-1", scan.id, [findingA, findingB]);

    expect(result).toEqual({ created: 2, updated: 0, reopened: 0 });
    const updatedScan = await db.securityScans.findById(scan.id);
    expect(updatedScan?.findingsIngestedAt).toBeInstanceOf(Date);

    const { items } = await db.auditLogs.list(
      "tenant-1",
      { skip: 0, limit: 10 },
      { action: "security.finding.ingested" },
    );
    expect(items).toHaveLength(1);
    expect(items[0].resourceId).toBe(scan.id);
    expect(items[0].metadata).toMatchObject({ scanner: "TRIVY", created: 2, updated: 0 });
  });

  it("dedupes repeat findings across scans instead of cloning them", async () => {
    const db = createFakeDb();
    const { service } = makeService(db);
    const scanA = await seedScan(db, "tenant-1");
    const scanB = await seedScan(db, "tenant-1");

    await service.ingest("tenant-1", scanA.id, [findingA, findingB]);
    const result = await service.ingest("tenant-1", scanB.id, [
      findingA, // same key — bumps lastSeenAt
      { ...findingB, line: 99 }, // different line — new dedup key
    ]);

    expect(result).toEqual({ created: 1, updated: 1, reopened: 0 });
    expect(await db.securityFindings.countByTenant("tenant-1")).toBe(3);
  });

  it("keys dedup by scanner, so findings from another scanner are distinct", async () => {
    const db = createFakeDb();
    const { service } = makeService(db);
    const trivy = await seedScan(db, "tenant-1", "COMPLETED", "TRIVY");
    const gitleaks = await seedScan(db, "tenant-1", "COMPLETED", "GITLEAKS");

    await service.ingest("tenant-1", trivy.id, [findingA]);
    const result = await service.ingest("tenant-1", gitleaks.id, [findingA]);

    expect(result).toEqual({ created: 1, updated: 0, reopened: 0 });
    expect(await db.securityFindings.countByTenant("tenant-1")).toBe(2);
  });

  it("re-ingesting the same scan is an idempotent no-op", async () => {
    const db = createFakeDb();
    const { service } = makeService(db);
    const scan = await seedScan(db, "tenant-1");

    const first = await service.ingest("tenant-1", scan.id, [findingA]);
    expect(first).toEqual({ created: 1, updated: 0, reopened: 0 });

    const second = await service.ingest("tenant-1", scan.id, [findingA, findingB]);
    expect(second).toEqual({ created: 0, updated: 0, reopened: 0 });
    expect(await db.securityFindings.countByTenant("tenant-1")).toBe(1);

    const { items } = await db.auditLogs.list(
      "tenant-1",
      { skip: 0, limit: 10 },
      { action: "security.finding.ingested" },
    );
    expect(items).toHaveLength(1);
  });

  it("refuses non-COMPLETED scans and unknown scans", async () => {
    const db = createFakeDb();
    const { service } = makeService(db);
    const pending = await seedScan(db, "tenant-1", "PENDING");

    await expect(service.ingest("tenant-1", pending.id, [findingA])).rejects.toMatchObject({
      status: 400,
    });
    await expect(service.ingest("tenant-1", "missing-scan", [findingA])).rejects.toMatchObject({
      status: 404,
    });
    expect(await db.securityFindings.countByTenant("tenant-1")).toBe(0);
  });

  it("rejects findings from another tenant's scan", async () => {
    const db = createFakeDb();
    const { service } = makeService(db);
    const scan = await seedScan(db, "tenant-1");

    await expect(service.ingest("tenant-2", scan.id, [findingA])).rejects.toMatchObject({
      status: 404,
    });
  });
});

describe("SecurityFindingService lifecycle", () => {
  it("transitions statuses with an audit trail and keeps them tenant-scoped", async () => {
    const db = createFakeDb();
    const { service } = makeService(db);
    const scan = await seedScan(db, "tenant-1");
    await service.ingest("tenant-1", scan.id, [findingA]);
    const { items } = await service.list("tenant-1", { skip: 0, limit: 10 }, {});
    const findingId = items[0].id;

    const confirmed = await service.updateStatus(
      "tenant-1",
      findingId,
      "CONFIRMED",
      { id: "user-1", email: "sec@test.org" },
    );
    expect(confirmed.status).toBe("CONFIRMED");

    const { items: audit } = await db.auditLogs.list(
      "tenant-1",
      { skip: 0, limit: 10 },
      { action: "security.finding.updated" },
    );
    expect(audit).toHaveLength(1);
    expect(audit[0].actorId).toBe("user-1");
    expect(audit[0].resourceId).toBe(findingId);
    expect(audit[0].metadata).toEqual({ status: "CONFIRMED" });

    await expect(
      service.updateStatus("tenant-2", findingId, "FIXED", { id: "u", email: "u@t.org" }),
    ).rejects.toMatchObject({ status: 404 });
    const unchanged = await service.get("tenant-1", findingId);
    expect(unchanged.status).toBe("CONFIRMED");
  });

  it("rejects unknown statuses", async () => {
    const db = createFakeDb();
    const { service } = makeService(db);
    const scan = await seedScan(db, "tenant-1");
    await service.ingest("tenant-1", scan.id, [findingA]);
    const { items } = await service.list("tenant-1", { skip: 0, limit: 10 }, {});

    await expect(
      service.updateStatus("tenant-1", items[0].id, "IGNORED" as never, {
        id: "user-1",
        email: "sec@test.org",
      }),
    ).rejects.toMatchObject({ status: 400 });
  });
});

describe("SecurityFindingService reopen lifecycle (Part B)", () => {
  it("re-opens a FIXED finding when a later scan re-detects it", async () => {
    const db = createFakeDb();
    const { service } = makeService(db);
    const scanA = await seedScan(db, "tenant-1");
    await service.ingest("tenant-1", scanA.id, [findingA]);
    const { items } = await service.list("tenant-1", { skip: 0, limit: 10 }, {});
    await service.updateStatus("tenant-1", items[0].id, "FIXED", {
      id: "user-1",
      email: "sec@test.org",
    });

    // Re-detection in a later scan re-opens and records the history trail.
    const scanB = await seedScan(db, "tenant-1");
    const result = await service.ingest("tenant-1", scanB.id, [findingA]);
    expect(result).toEqual({ created: 0, updated: 1, reopened: 1 });

    const reopened = await service.get("tenant-1", items[0].id);
    expect(reopened.status).toBe("OPEN");
    const reopenEntry = reopened.history.find((h) => h.action === "REOPENED");
    expect(reopenEntry).toBeDefined();
    expect(reopenEntry?.from).toBe("FIXED");
    expect(reopenEntry?.to).toBe("OPEN");
  });

  it("keeps an accepted risk closed while its acceptance has not expired", async () => {
    const db = createFakeDb();
    const { service } = makeService(db);
    const scanA = await seedScan(db, "tenant-1");
    await service.ingest("tenant-1", scanA.id, [findingA]);
    const { items } = await service.list("tenant-1", { skip: 0, limit: 10 }, {});
    const future = new Date(Date.now() + 90 * 24 * 60 * 60 * 1000);
    await service.requestRiskAcceptance(
      "tenant-1",
      items[0].id,
      { status: "WONT_FIX", reason: "Accepted business risk", expiresAt: future },
      { id: "user-1", email: "sec@test.org" },
    );
    await service.decideRiskAcceptance(
      "tenant-1",
      items[0].id,
      { decision: "APPROVE" },
      { id: "user-2", email: "approver@test.org" },
    );

    // Re-detection before expiry refreshes the seen timestamp but never
    // resurrects the user's decision.
    const scanB = await seedScan(db, "tenant-1");
    const result = await service.ingest("tenant-1", scanB.id, [findingA]);
    expect(result.reopened).toBe(0);

    const stillClosed = await service.get("tenant-1", items[0].id);
    expect(stillClosed.status).toBe("WONT_FIX");
    expect(stillClosed.history.find((h) => h.action === "REOPENED")).toBeUndefined();
  });

  it("re-opens an accepted risk once its acceptance expired", async () => {
    const db = createFakeDb();
    const { service } = makeService(db);
    const scanA = await seedScan(db, "tenant-1");
    await service.ingest("tenant-1", scanA.id, [findingA]);
    const { items } = await service.list("tenant-1", { skip: 0, limit: 10 }, {});
    const future = new Date(Date.now() + 90 * 24 * 60 * 60 * 1000);
    await service.requestRiskAcceptance(
      "tenant-1",
      items[0].id,
      { status: "FALSE_POSITIVE", reason: "Tooling artifact", expiresAt: future },
      { id: "user-1", email: "sec@test.org" },
    );
    await service.decideRiskAcceptance(
      "tenant-1",
      items[0].id,
      { decision: "APPROVE" },
      { id: "user-2", email: "approver@test.org" },
    );

    // Backdate the accepted-risk deadline past expiry, then re-detect.
    const record = await db.securityFindings.findById(items[0].id);
    record!.acceptedRiskExpiresAt = new Date(Date.now() - 60_000);
    const scanB = await seedScan(db, "tenant-1");
    const result = await service.ingest("tenant-1", scanB.id, [findingA]);
    expect(result.reopened).toBe(1);

    const reopened = await service.get("tenant-1", items[0].id);
    expect(reopened.status).toBe("OPEN");
    expect(reopened.acceptedRiskExpiresAt).toBeNull();
  });
});

describe("SecurityFindingService.metrics", () => {
  it("reports the Security Command Center overview counts", async () => {
    const db = createFakeDb();
    const { service } = makeService(db);

    const completed = await seedScan(db, "tenant-1", "COMPLETED");
    await db.securityScans.create({
      tenantId: "tenant-1",
      scanner: "TRIVY",
      repository: "hemas/payments",
      trigger: "MANUAL",
      status: "RUNNING",
    });
    await db.securityScans.create({
      tenantId: "tenant-1",
      scanner: "GITLEAKS",
      repository: "hemas/web",
      trigger: "MANUAL",
      status: "PENDING",
    });
    // A stale scan outside the 24h window must not count as recent.
    const stale = await seedScan(db, "tenant-1", "COMPLETED");
    const old = new Date(Date.now() - 25 * 60 * 60 * 1000);
    (await db.securityScans.findById(stale.id))!.createdAt = old;
    (await db.securityScans.findById(stale.id))!.updatedAt = old;

    await service.ingest("tenant-1", completed.id, [
      findingA,
      findingB,
      { ruleId: "CVE-2024-9999", severity: "HIGH", filePath: "src/app.ts", message: "x" },
    ]);
    const { items } = await service.list("tenant-1", { skip: 0, limit: 10 }, {});
    await service.updateStatus("tenant-1", items[0].id, "FIXED", {
      id: "user-1",
      email: "sec@test.org",
    });
    // FALSE_POSITIVE requires the risk-acceptance approval workflow (Part B):
    // requested by one actor, approved by another, with a mandatory expiry.
    const expiry = new Date(Date.now() + 90 * 24 * 60 * 60 * 1000);
    await service.requestRiskAcceptance(
      "tenant-1",
      items[1].id,
      { status: "FALSE_POSITIVE", reason: "Test tooling artifact", expiresAt: expiry },
      { id: "user-1", email: "sec@test.org" },
    );
    await service.decideRiskAcceptance(
      "tenant-1",
      items[1].id,
      { decision: "APPROVE" },
      { id: "user-2", email: "approver@test.org" },
    );

    const overview = await service.metrics("tenant-1");

    expect(overview.totalFindings).toBe(3);
    expect(overview.openFindings).toBe(1); // the single OPEN finding
    expect(overview.bySeverity).toEqual({ HIGH: 2, CRITICAL: 1 });
    expect(overview.byStatus).toEqual({ OPEN: 1, FIXED: 1, FALSE_POSITIVE: 1 });
    expect(overview.recentScans).toBe(3); // completed + running + pending
    expect(overview.activeScans).toBe(2); // running + pending

    // Other tenants see none of it.
    const empty = await service.metrics("tenant-2");
    expect(empty.totalFindings).toBe(0);
    expect(empty.recentScans).toBe(0);
  });
});

describe("SecurityFindingService accepted-risk expiry (B7)", () => {
  const futureExpiry = new Date(Date.now() + 90 * 24 * 60 * 60 * 1000);

  it("stores the accepted-risk deadline and exposes it on the DTO", async () => {
    const db = createFakeDb();
    const { service } = makeService(db);
    const scan = await seedScan(db, "tenant-1");
    await service.ingest("tenant-1", scan.id, [findingA]);
    const { items } = await service.list("tenant-1", { skip: 0, limit: 10 }, {});

    // Part B: WONT_FIX goes through the risk-acceptance approval workflow.
    await service.requestRiskAcceptance(
      "tenant-1",
      items[0].id,
      { status: "WONT_FIX", reason: "Accepted business risk", expiresAt: futureExpiry },
      { id: "user-1", email: "sec@test.org" },
    );
    const updated = await service.decideRiskAcceptance(
      "tenant-1",
      items[0].id,
      { decision: "APPROVE" },
      { id: "user-2", email: "approver@test.org" },
    );
    expect(updated.status).toBe("WONT_FIX");
    expect(updated.acceptedRiskExpiresAt).toBe(futureExpiry.toISOString());
    expect(updated.riskAcceptance?.status).toBe("APPROVED");
  });

  it("clears the deadline when the finding leaves accepted-risk statuses", async () => {
    const db = createFakeDb();
    const { service } = makeService(db);
    const scan = await seedScan(db, "tenant-1");
    await service.ingest("tenant-1", scan.id, [findingA]);
    const { items } = await service.list("tenant-1", { skip: 0, limit: 10 }, {});
    await service.requestRiskAcceptance(
      "tenant-1",
      items[0].id,
      { status: "WONT_FIX", reason: "Accepted business risk", expiresAt: futureExpiry },
      { id: "user-1", email: "sec@test.org" },
    );
    await service.decideRiskAcceptance(
      "tenant-1",
      items[0].id,
      { decision: "APPROVE" },
      { id: "user-2", email: "approver@test.org" },
    );

    // Moving out without passing an expiry must still clear the deadline.
    const fixed = await service.updateStatus(
      "tenant-1",
      items[0].id,
      "FIXED",
      { id: "user-1", email: "sec@test.org" },
    );
    expect(fixed.status).toBe("FIXED");
    expect(fixed.acceptedRiskExpiresAt).toBeNull();

    const record = await db.securityFindings.findById(items[0].id);
    expect(record?.acceptedRiskExpiresAt).toBeUndefined();
  });

  it("rejects direct transitions to accepted-risk statuses without the approval workflow", async () => {
    const db = createFakeDb();
    const { service } = makeService(db);
    const scan = await seedScan(db, "tenant-1");
    await service.ingest("tenant-1", scan.id, [findingA]);
    const { items } = await service.list("tenant-1", { skip: 0, limit: 10 }, {});

    // Part B: WONT_FIX/FALSE_POSITIVE are only reachable through an
    // approved risk acceptance — direct transitions are rejected outright.
    for (const status of ["WONT_FIX", "FALSE_POSITIVE"] as const) {
      await expect(
        service.updateStatus("tenant-1", items[0].id, status, {
          id: "user-1",
          email: "sec@test.org",
        }),
      ).rejects.toMatchObject({ status: 400 });
    }
    const unchanged = await service.get("tenant-1", items[0].id);
    expect(unchanged.status).toBe("OPEN");
    expect(unchanged.acceptedRiskExpiresAt).toBeNull();
  });

  it("ignores an explicit expiry for non-accepted-risk statuses", async () => {
    const db = createFakeDb();
    const { service } = makeService(db);
    const scan = await seedScan(db, "tenant-1");
    await service.ingest("tenant-1", scan.id, [findingA]);
    const { items } = await service.list("tenant-1", { skip: 0, limit: 10 }, {});

    const confirmed = await service.updateStatus(
      "tenant-1",
      items[0].id,
      "CONFIRMED",
      { id: "user-1", email: "sec@test.org" },
      futureExpiry,
    );
    expect(confirmed.acceptedRiskExpiresAt).toBeNull();
  });
});

describe("SecurityFindingService notification hooks (B7)", () => {
  async function seedRecipient(db: Db, tenantId: string, email: string) {
    const user = await db.users.create({
      email,
      passwordHash: "not-a-real-hash",
      name: email,
      status: "ACTIVE",
    });
    await db.memberships.create({
      userId: user.id,
      tenantId,
      role: "SECURITY_ENGINEER",
    });
  }

  function makeHookedService(db: Db) {
    const audit = new AuditService(db);
    const notifications = new SecurityNotificationService(
      db,
      audit,
      undefined,
      vi.fn().mockResolvedValue(undefined),
    );
    return { service: new SecurityFindingService(db, audit, notifications) };
  }

  it("notifies SECRET_DETECTED for Gitleaks findings without exposing secret contents", async () => {
    const db = createFakeDb();
    await seedRecipient(db, "tenant-1", "sec@test.org");
    const { service } = makeHookedService(db);
    const scan = await seedScan(db, "tenant-1", "COMPLETED", "GITLEAKS");
    const secretFinding: ScannerFinding = {
      ruleId: "generic-api-key",
      severity: "HIGH",
      filePath: "src/config.ts",
      line: 42,
      message: "Found API key sk_live_4eC39HqLyjWDarjtT1zdp7dc",
      evidence: "const KEY = 'sk_live_4eC39HqLyjWDarjtT1zdp7dc'",
    };

    await service.ingest("tenant-1", scan.id, [secretFinding]);

    const { items } = await db.securityNotifications.listByTenant(
      "tenant-1",
      { skip: 0, limit: 10 },
      { eventType: "SECRET_DETECTED" },
    );
    expect(items).toHaveLength(1);
    expect(items[0].subject).toContain("hemas/payments");
    expect(items[0].body).toContain("generic-api-key");
    expect(items[0].body).toContain("src/config.ts");
    // The actual secret and the finding evidence never leak into the email.
    expect(items[0].body).not.toContain("sk_live");
    expect(items[0].body).not.toContain("4eC39HqLyjWDarjtT1zdp7dc");
  });

  it("notifies CRITICAL_FINDING for non-Gitleaks critical findings only", async () => {
    const db = createFakeDb();
    await seedRecipient(db, "tenant-1", "sec@test.org");
    const { service } = makeHookedService(db);
    const scan = await seedScan(db, "tenant-1");

    await service.ingest("tenant-1", scan.id, [findingA, findingB]);

    const { items } = await db.securityNotifications.listByTenant(
      "tenant-1",
      { skip: 0, limit: 10 },
      { eventType: "CRITICAL_FINDING" },
    );
    expect(items).toHaveLength(1); // HIGH finding is not notified
    expect(items[0].body).toContain("CVE-2024-5678");
    expect(items[0].body).not.toContain("CVE-2024-1234");
  });

  it("does not double-notify for Gitleaks critical findings or updated records", async () => {
    const db = createFakeDb();
    await seedRecipient(db, "tenant-1", "sec@test.org");
    const { service } = makeHookedService(db);
    const scan = await seedScan(db, "tenant-1", "COMPLETED", "GITLEAKS");
    const gitleaksCritical: ScannerFinding = {
      ruleId: "aws-access-key",
      severity: "CRITICAL",
      filePath: ".env",
      line: 1,
      message: "Found AWS key AKIAIOSFODNN7EXAMPLE",
    };

    await service.ingest("tenant-1", scan.id, [gitleaksCritical]);

    const secret = await db.securityNotifications.listByTenant(
      "tenant-1",
      { skip: 0, limit: 10 },
      { eventType: "SECRET_DETECTED" },
    );
    const critical = await db.securityNotifications.listByTenant(
      "tenant-1",
      { skip: 0, limit: 10 },
      { eventType: "CRITICAL_FINDING" },
    );
    expect(secret.total).toBe(1);
    expect(critical.total).toBe(0); // one event, not two

    // Re-ingestion dedupes: the update path never notifies again.
    const scanB = await seedScan(db, "tenant-1", "COMPLETED", "GITLEAKS");
    await service.ingest("tenant-1", scanB.id, [gitleaksCritical]);
    expect(
      await db.securityNotifications.countByTenant("tenant-1"),
    ).toBe(1);
  });
});

describe("SecurityFindingService.purgeRetention", () => {
  it("removes findings last seen before the cutoff and audits the purge", async () => {
    const db = createFakeDb();
    const { service } = makeService(db);
    const scanA = await seedScan(db, "tenant-1");
    await service.ingest("tenant-1", scanA.id, [findingA, findingB]);
    const { items } = await service.list("tenant-1", { skip: 0, limit: 10 }, {});

    // Backdate every finding, then re-see only one via a later scan.
    const old = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000);
    for (const f of items) {
      (await db.securityFindings.findById(f.id))!.lastSeenAt = old;
    }
    const scanB = await seedScan(db, "tenant-1");
    await service.ingest("tenant-1", scanB.id, [findingA]);

    const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const removed = await service.purgeRetention("tenant-1", cutoff);
    expect(removed).toBe(1);
    expect(await db.securityFindings.countByTenant("tenant-1")).toBe(1);

    const { items: audit } = await db.auditLogs.list(
      "tenant-1",
      { skip: 0, limit: 10 },
      { action: "security.findings.purged" },
    );
    expect(audit).toHaveLength(1);
    expect(audit[0].metadata).toMatchObject({ removed: 1 });

    // A second purge with nothing to remove stays silent.
    expect(await service.purgeRetention("tenant-1", cutoff)).toBe(0);
    const { items: auditAfter } = await db.auditLogs.list(
      "tenant-1",
      { skip: 0, limit: 10 },
      { action: "security.findings.purged" },
    );
    expect(auditAfter).toHaveLength(1);
  });
});
