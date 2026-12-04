import { Job } from "bullmq";
import type { ScannerFinding } from "@premortem/connectors";
import type {
  WorkerSupport,
} from "@premortem/api/worker-support";
import { getLogger } from "./logger";

/**
 * Scan findings ingestion (B3): normalizes a COMPLETED scan's findings into
 * the findings collection via the shared SecurityFindingService (same dedup,
 * lifecycle and audit rules as the API).
 *
 * The findings themselves are read from the persisted scan artifact, never
 * from the job payload: the scan processor writes the artifact BEFORE
 * marking the scan COMPLETED (gap 3), so a lost or delayed ingestion job
 * can always be re-enqueued by the recovery sweep without losing scanner
 * output. A legacy payload with an embedded findings array is still
 * accepted for backward compatibility with in-flight jobs.
 *
 * - Ownership: the scan must belong to the job's tenant.
 * - Trust: only COMPLETED scans are ingested; the service refuses others.
 * - Idempotency: the service no-ops when the scan's findings were already
 *   ingested (findingsIngestedAt), so re-delivery is safe.
 * - Failures: persistence errors are rethrown for BullMQ retry (job-level
 *   attempts are set by the producer).
 */
export async function scanIngestionProcessor(
  support: Pick<WorkerSupport, "db" | "securityFindings">,
  job: Job,
): Promise<void> {
  const { scanId, tenantId, findings } = job.data as {
    scanId: string;
    tenantId: string;
    findings?: unknown[];
  };
  if (!scanId || !tenantId) {
    throw new Error(`invalid scan-ingestion job ${job.id}: missing scanId/tenantId`);
  }

  const scan = await support.db.securityScans.findByTenantAndId(tenantId, scanId);
  if (!scan) {
    getLogger().warn({ scanId, tenantId }, "scan-ingestion: scan not found for tenant");
    return;
  }

  let findingsToIngest: unknown[] | null = Array.isArray(findings) ? findings : null;
  if (!findingsToIngest) {
    const artifact = await support.db.securityScanArtifacts.findByTenantAndScan(
      tenantId,
      scanId,
    );
    if (!artifact) {
      // No durable copy of the findings: refuse to invent data and let the
      // job retry (the recovery sweep is the final backstop).
      throw new Error(
        `scan-ingestion ${job.id}: no findings artifact persisted for scan ${scanId}`,
      );
    }
    findingsToIngest = artifact.findings;
  }

  const result = await support.securityFindings.ingest(
    tenantId,
    scanId,
    findingsToIngest as ScannerFinding[],
  );
  getLogger().info(
    { scanId, scanner: scan.scanner, created: result.created, updated: result.updated },
    "scan findings ingested",
  );
}
