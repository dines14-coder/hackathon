import { Job } from "bullmq";
import { ConnectorError } from "@premortem/connectors";
import type {
  EnqueueJob,
  WorkerSupport,
} from "@premortem/api/worker-support";
import { runScan as defaultRunScan } from "@premortem/scanners";
import type { ScanResultSummary, ScanRequest } from "@premortem/connectors";
import { getLogger } from "./logger";
import {
  CheckoutFn,
  checkoutSource,
  cleanupCheckout,
  resolveScmToken,
} from "./sourceCheckout";

/**
 * Security scan execution (B2): the ONLY place in the platform that runs
 * scanner binaries. One checkout → one scanner run → one persisted summary.
 *
 * - Ownership: the job payload must match the persisted scan's tenant.
 * - Idempotency: terminal scans are never re-run on re-delivery.
 * - Honesty: results are the scanner's real output; failures are recorded
 *   on the scan record. Checkout failures are retryable (rethrown to
 *   BullMQ); everything else lands as a terminal scan status.
 * - Isolation: the checkout directory is a fresh temp dir, removed after
 *   the scan; nothing user-supplied reaches the process argv (B9).
 */
export interface SecurityScanProcessorDeps {
  checkout?: CheckoutFn;
  runScan?: (request: ScanRequest) => Promise<ScanResultSummary>;
}

const TERMINAL = new Set([
  "COMPLETED",
  "FAILED",
  "TIMED_OUT",
  "INCOMPLETE",
  "CANCELLED",
]);

export async function securityScanProcessor(
  support: Pick<WorkerSupport, "db" | "securityScans" | "secrets" | "enqueue">,
  job: Job,
  deps: SecurityScanProcessorDeps = {},
): Promise<void> {
  const { scanId, tenantId } = job.data as {
    scanId: string;
    tenantId: string;
  };
  if (!scanId || !tenantId) {
    throw new Error(`invalid security-scans job ${job.id}: missing scanId/tenantId`);
  }

  const scan = await support.db.securityScans.findByTenantAndId(tenantId, scanId);
  if (!scan) {
    getLogger().warn({ scanId, tenantId }, "security-scans: scan not found for tenant");
    return;
  }
  if (TERMINAL.has(scan.status)) {
    return; // idempotent re-delivery — never re-run a finished scan
  }

  await support.securityScans.markStarted(scanId);

  const checkout = deps.checkout ?? checkoutSource;
  const runScanFn = deps.runScan ?? defaultRunScan;
  let dir: string | null = null;
  try {
    const token = await resolveScmToken(support.db, support.secrets, tenantId);
    if (token === null) {
      // No CONNECTED SCM integration with credentials: an unauthenticated
      // clone of a private repo would fail anyway, so fail fast honestly.
      await support.securityScans.markFailed(
        scanId,
        "no CONNECTED github-scm integration with credentials — scan aborted",
      );
      return;
    }
    const checkoutResult = await checkout(
      {
        repository: scan.repository,
        branch: scan.branch,
        commitSha: scan.commitSha,
      },
      token,
    );
    dir = checkoutResult.dir;
    const summary = await runScanFn({
      scanner: scan.scanner,
      targetPath: dir,
      ref: scan.branch,
      commitSha: scan.commitSha,
    });
    if (summary.outcome === "COMPLETED" && summary.findings.length > 0) {
      // Durable ingestion (gap 3): findings are persisted to the scan
      // artifact BEFORE the scan is marked complete. The ingestion queue
      // payload then carries only {scanId, tenantId} — if the enqueue or a
      // later ingestion attempt is lost, the recovery sweep can re-enqueue
      // from the artifact instead of losing real scanner output.
      await support.db.securityScanArtifacts.create({
        tenantId,
        scanId,
        findings: summary.findings,
        truncated: summary.truncated,
      });
    }
    // Gap 5: link the scan to the EXACT commit that was checked out. When
    // the scan did not pin a sha, record the branch tip the checkout
    // resolved to so every ingested finding references a real revision.
    if (!scan.commitSha) {
      await support.db.securityScans.update(scanId, {
        commitSha: checkoutResult.headSha,
      });
    }
    await support.securityScans.complete(scanId, summary);
    if (summary.outcome === "COMPLETED" && summary.findings.length > 0) {
      await support.enqueue({
        queue: "scan-ingestion",
        data: { scanId, tenantId },
      });
    }
    getLogger().info(
      { scanId, scanner: scan.scanner, outcome: summary.outcome, findings: summary.findings.length },
      "security scan finished",
    );
  } catch (err) {
    if (err instanceof ConnectorError && err.retryable) {
      throw err; // BullMQ retry with backoff (checkout network/timeout errors)
    }
    const message = err instanceof Error ? err.message : String(err);
    await support.securityScans.markFailed(scanId, message).catch(() => undefined);
    getLogger().warn(
      { scanId, err: message },
      "security scan failed permanently",
    );
  } finally {
    if (dir) await cleanupCheckout(dir);
  }
}
