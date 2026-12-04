import { describe, expect, it, vi } from "vitest";
import type { Job } from "bullmq";
import type { ScannerFinding } from "@premortem/connectors";
import type { WorkerSupport } from "@premortem/api/worker-support";
import { scanIngestionProcessor } from "./scanIngestionProcessor";

/**
 * Scan findings ingestion processor tests (B3): the bridge between a
 * COMPLETED scan's findings payload and the shared SecurityFindingService.
 * The processor itself only validates the payload and delegates — dedup,
 * idempotency and lifecycle rules live in the service (covered by its own
 * tests in the API workspace).
 */

const jobOf = (data: Record<string, unknown>): Job =>
  ({ id: "job-1", data }) as unknown as Job;

const findings: ScannerFinding[] = [
  { ruleId: "CVE-2024-1234", severity: "HIGH", filePath: "package.json", message: "vuln" },
  { ruleId: "CVE-2024-5678", severity: "CRITICAL", filePath: "yarn.lock", message: "vuln" },
];

const scan = {
  id: "scan-1",
  tenantId: "tenant-1",
  scanner: "TRIVY",
  repository: "hemas/payments",
  trigger: "MANUAL",
  status: "COMPLETED",
  createdAt: new Date(),
  updatedAt: new Date(),
};

function makeSupport() {
  const findByTenantAndId = vi.fn();
  const findByTenantAndScan = vi.fn();
  const ingest = vi.fn();
  const support = {
    db: {
      securityScans: { findByTenantAndId },
      securityScanArtifacts: { findByTenantAndScan },
    } as unknown as WorkerSupport["db"],
    securityFindings: { ingest },
  } as unknown as Pick<WorkerSupport, "db" | "securityFindings">;
  return { support, findByTenantAndId, findByTenantAndScan, ingest };
}

describe("scanIngestionProcessor", () => {
  it("ingests the payload's findings for the scan's tenant", async () => {
    const mocks = makeSupport();
    mocks.findByTenantAndId.mockResolvedValue(scan);
    mocks.ingest.mockResolvedValue({ created: 2, updated: 0 });

    await scanIngestionProcessor(
      mocks.support,
      jobOf({ scanId: "scan-1", tenantId: "tenant-1", findings }),
    );

    expect(mocks.findByTenantAndId).toHaveBeenCalledWith("tenant-1", "scan-1");
    expect(mocks.ingest).toHaveBeenCalledWith("tenant-1", "scan-1", findings);
  });

  it("skips scans not owned by the job's tenant", async () => {
    const mocks = makeSupport();
    mocks.findByTenantAndId.mockResolvedValue(null);

    await scanIngestionProcessor(
      mocks.support,
      jobOf({ scanId: "scan-1", tenantId: "tenant-1", findings }),
    );

    expect(mocks.ingest).not.toHaveBeenCalled();
  });

  it("ingests findings from the persisted artifact when the payload carries no findings", async () => {
    const mocks = makeSupport();
    mocks.findByTenantAndId.mockResolvedValue(scan);
    mocks.findByTenantAndScan.mockResolvedValue({ scanId: "scan-1", findings });
    mocks.ingest.mockResolvedValue({ created: 2, updated: 0 });

    await scanIngestionProcessor(
      mocks.support,
      jobOf({ scanId: "scan-1", tenantId: "tenant-1" }),
    );

    expect(mocks.findByTenantAndScan).toHaveBeenCalledWith("tenant-1", "scan-1");
    expect(mocks.ingest).toHaveBeenCalledWith("tenant-1", "scan-1", findings);
  });

  it("retries when neither the payload nor a persisted artifact holds findings", async () => {
    const mocks = makeSupport();
    mocks.findByTenantAndId.mockResolvedValue(scan);
    mocks.findByTenantAndScan.mockResolvedValue(null);

    await expect(
      scanIngestionProcessor(mocks.support, jobOf({ scanId: "scan-1", tenantId: "tenant-1" })),
    ).rejects.toThrow(/no findings artifact persisted/);
    expect(mocks.ingest).not.toHaveBeenCalled();
  });

  it("rejects jobs missing scanId or tenantId", async () => {
    const mocks = makeSupport();
    await expect(
      scanIngestionProcessor(mocks.support, jobOf({ tenantId: "tenant-1", findings })),
    ).rejects.toThrow(/missing scanId/);
    await expect(
      scanIngestionProcessor(mocks.support, jobOf({ scanId: "scan-1", findings })),
    ).rejects.toThrow(/missing scanId/);
    expect(mocks.ingest).not.toHaveBeenCalled();
  });

  it("propagates persistence errors so BullMQ retries the job", async () => {
    const mocks = makeSupport();
    mocks.findByTenantAndId.mockResolvedValue(scan);
    mocks.ingest.mockRejectedValue(new Error("mongo unavailable"));

    await expect(
      scanIngestionProcessor(
        mocks.support,
        jobOf({ scanId: "scan-1", tenantId: "tenant-1", findings }),
      ),
    ).rejects.toThrow("mongo unavailable");
  });
});
