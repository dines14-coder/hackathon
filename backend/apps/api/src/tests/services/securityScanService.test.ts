import { describe, expect, it, vi } from "vitest";
import { ScanResultSummary } from "@premortem/connectors";
import { createLogger } from "../../logger";
import { EnqueueJob } from "../../queue";
import { AuditService } from "../../services/auditService";
import { SecurityScanService } from "../../services/securityScanService";
import { Db } from "../../repos";
import { createFakeDb } from "../helpers/fakeDb";

createLogger("error");

/**
 * Security scan service tests (B2): the API-side orchestration contract.
 * The service never executes scanners — it persists PENDING records, hands
 * work to the `security-scans` queue and accepts real worker summaries via
 * markStarted / complete / markFailed. Only counts are persisted; finding
 * contents flow through the scan-ingestion pipeline (B3).
 */
function makeService(db: Db) {
  const enqueue = vi.fn<EnqueueJob>();
  const audit = new AuditService(db);
  const service = new SecurityScanService(db, audit, enqueue);
  return { service, enqueue, audit };
}

const actor = { id: "user-1", email: "sec@test.org", role: "SECURITY_ENGINEER" };

function summaryOf(
  outcome: ScanResultSummary["outcome"],
  findings: ScanResultSummary["findings"],
): ScanResultSummary {
  return {
    scanner: "TRIVY",
    outcome,
    exitCode: outcome === "COMPLETED" ? 1 : 2,
    startedAt: new Date(),
    finishedAt: new Date(),
    durationMs: 100,
    findings,
    truncated: outcome === "INCOMPLETE",
    errorMessage: outcome === "FAILED" ? "scanner crashed" : undefined,
  };
}

describe("SecurityScanService.request", () => {
  it("persists a PENDING scan, enqueues the security-scans job and audits", async () => {
    const db = createFakeDb();
    const { service, enqueue } = makeService(db);

    const dto = await service.request(
      "tenant-1",
      { scanner: "TRIVY", repository: "hemas/payments", branch: "main" },
      actor,
    );

    expect(dto.status).toBe("PENDING");
    expect(dto.scannerName).toBe("Trivy");
    expect(dto.trigger).toBe("MANUAL");
    expect(dto.findingsCount).toBe(0);

    expect(enqueue).toHaveBeenCalledWith({
      queue: "security-scans",
      data: { scanId: dto.id, tenantId: "tenant-1" },
    });

    const { items } = await db.auditLogs.list(
      "tenant-1",
      { skip: 0, limit: 10 },
      { action: "security.scan.requested" },
    );
    expect(items).toHaveLength(1);
    expect(items[0].resourceId).toBe(dto.id);
    expect(items[0].metadata).toMatchObject({ scanner: "TRIVY", repository: "hemas/payments" });
  });

  it("rejects unknown scanners", async () => {
    const db = createFakeDb();
    const { service } = makeService(db);
    await expect(
      service.request(
        "tenant-1",
        { scanner: "NUCLEI" as never, repository: "hemas/payments" },
        actor,
      ),
    ).rejects.toMatchObject({ status: 400 });
  });

  it("rejects unknown projects", async () => {
    const db = createFakeDb();
    const { service } = makeService(db);
    await expect(
      service.request(
        "tenant-1",
        { scanner: "TRIVY", repository: "hemas/payments", projectId: "nope" },
        actor,
      ),
    ).rejects.toMatchObject({ status: 404 });
  });

  it("marks the scan FAILED when the job cannot be enqueued", async () => {
    const db = createFakeDb();
    const audit = new AuditService(db);
    const enqueue = vi.fn().mockRejectedValue(new Error("redis down"));
    const service = new SecurityScanService(db, audit, enqueue);

    await expect(
      service.request("tenant-1", { scanner: "TRIVY", repository: "hemas/payments" }, actor),
    ).rejects.toThrow("redis down");

    const { items } = await db.securityScans.list("tenant-1", { skip: 0, limit: 10 }, {});
    expect(items).toHaveLength(1);
    expect(items[0].status).toBe("FAILED");
    expect(items[0].errorMessage).toBe("scan job could not be enqueued");
  });
});

describe("SecurityScanService worker hooks", () => {
  it("markStarted moves PENDING → RUNNING", async () => {
    const db = createFakeDb();
    const { service } = makeService(db);
    const dto = await service.request(
      "tenant-1",
      { scanner: "TRIVY", repository: "hemas/payments" },
      actor,
    );

    await service.markStarted(dto.id);
    const after = await service.get("tenant-1", dto.id);
    expect(after.status).toBe("RUNNING");
    expect(after.startedAt).toBeTruthy();
  });

  it("complete persists real summaries with severity counts and maps outcomes", async () => {
    const db = createFakeDb();
    const { service } = makeService(db);
    const dto = await service.request(
      "tenant-1",
      { scanner: "TRIVY", repository: "hemas/payments" },
      actor,
    );
    await service.markStarted(dto.id);

    const completed = await service.complete(
      dto.id,
      summaryOf("COMPLETED", [
        { ruleId: "CVE-1", severity: "HIGH", message: "a" },
        { ruleId: "CVE-2", severity: "CRITICAL", message: "b" },
        { ruleId: "CVE-3", severity: "HIGH", message: "c" },
      ]),
    );
    expect(completed.status).toBe("COMPLETED");
    expect(completed.outcome).toBe("COMPLETED");
    expect(completed.findingsCount).toBe(3);
    expect(completed.severityCounts).toEqual({ HIGH: 2, CRITICAL: 1 });
    expect(completed.finishedAt).toBeTruthy();

    const { items } = await db.auditLogs.list(
      "tenant-1",
      { skip: 0, limit: 10 },
      { action: "security.scan.completed" },
    );
    expect(items).toHaveLength(1);

    // Terminal idempotency: a late re-delivery must never overwrite.
    await service.complete(dto.id, summaryOf("TIMED_OUT", []));
    const unchanged = await service.get("tenant-1", dto.id);
    expect(unchanged.status).toBe("COMPLETED");
    expect(unchanged.findingsCount).toBe(3);
  });

  it("complete maps FAILED, TIMED_OUT and INCOMPLETE outcomes honestly", async () => {
    const db = createFakeDb();
    const { service } = makeService(db);

    const timedOut = await service.request(
      "tenant-1",
      { scanner: "TRIVY", repository: "hemas/payments" },
      actor,
    );
    await service.complete(timedOut.id, summaryOf("TIMED_OUT", []));
    expect((await service.get("tenant-1", timedOut.id)).status).toBe("TIMED_OUT");

    const incomplete = await service.request(
      "tenant-1",
      { scanner: "SEMGREP_SAST", repository: "hemas/payments" },
      actor,
    );
    await service.complete(incomplete.id, summaryOf("INCOMPLETE", []));
    const incompleteDto = await service.get("tenant-1", incomplete.id);
    expect(incompleteDto.status).toBe("INCOMPLETE");
    expect(incompleteDto.truncated).toBe(true);

    const failed = await service.request(
      "tenant-1",
      { scanner: "GITLEAKS", repository: "hemas/payments" },
      actor,
    );
    await service.complete(failed.id, summaryOf("FAILED", []));
    const failedDto = await service.get("tenant-1", failed.id);
    expect(failedDto.status).toBe("FAILED");
    expect(failedDto.errorMessage).toBe("scanner crashed");
  });

  it("markFailed records a terminal failure, slices messages and audits", async () => {
    const db = createFakeDb();
    const { service } = makeService(db);
    const dto = await service.request(
      "tenant-1",
      { scanner: "TRIVY", repository: "hemas/payments" },
      actor,
    );
    await service.markStarted(dto.id);

    const long = "x".repeat(5_000);
    await service.markFailed(dto.id, long);
    const after = await service.get("tenant-1", dto.id);
    expect(after.status).toBe("FAILED");
    expect(after.outcome).toBe("FAILED");
    expect(after.errorMessage).toHaveLength(2_000);

    const { items } = await db.auditLogs.list(
      "tenant-1",
      { skip: 0, limit: 10 },
      { action: "security.scan.failed" },
    );
    expect(items).toHaveLength(1);
  });
});

describe("SecurityScanService reads", () => {
  it("keeps scans tenant-scoped", async () => {
    const db = createFakeDb();
    const { service } = makeService(db);
    const dto = await service.request(
      "tenant-1",
      { scanner: "TRIVY", repository: "hemas/payments" },
      actor,
    );

    await expect(service.get("tenant-2", dto.id)).rejects.toMatchObject({ status: 404 });

    const list = await service.list("tenant-1", { skip: 0, limit: 10 }, {});
    expect(list.total).toBe(1);
    const otherList = await service.list("tenant-2", { skip: 0, limit: 10 }, {});
    expect(otherList.total).toBe(0);
  });

  it("filters listings by scanner and status", async () => {
    const db = createFakeDb();
    const { service } = makeService(db);
    await service.request("tenant-1", { scanner: "TRIVY", repository: "hemas/payments" }, actor);
    const gitleaks = await service.request(
      "tenant-1",
      { scanner: "GITLEAKS", repository: "hemas/web" },
      actor,
    );
    await service.complete(gitleaks.id, summaryOf("COMPLETED", []));

    const trivyOnly = await service.list("tenant-1", { skip: 0, limit: 10 }, { scanner: "TRIVY" });
    expect(trivyOnly.total).toBe(1);
    expect(trivyOnly.items[0].scanner).toBe("TRIVY");

    const completedOnly = await service.list(
      "tenant-1",
      { skip: 0, limit: 10 },
      { status: "COMPLETED" },
    );
    expect(completedOnly.total).toBe(1);
    expect(completedOnly.items[0].id).toBe(gitleaks.id);
  });
});
