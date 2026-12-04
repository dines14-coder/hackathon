import { EnqueueJob, ExecutionService, WorkerSupport } from "@premortem/api/worker-support";
import { getLogger } from "./logger";

/**
 * Recovery sweeps (Phase 2 stabilization A2.4 / A3.3; extended for gap 6).
 *
 * Bounded, idempotent repair loops that run at worker startup and then on an
 * interval:
 *
 *  1. Webhook events: RECEIVED events whose queue hand-off never succeeded
 *     (or whose job was lost before processing) are re-enqueued — at most
 *     MAX_WEBHOOK_ENQUEUE_ATTEMPTS times. Exhausted events are marked FAILED
 *     so they are visible in the monitoring endpoint instead of silently
 *     rotting in RECEIVED.
 *
 *  2. Pipeline executions: in-flight executions whose sync cadence was lost
 *     (worker restarts, queue outages) are re-queued for a sync, bounded by
 *     ExecutionService.MAX_RECOVERY_ATTEMPTS per execution.
 *
 *  3. Security scans (gap 6): PENDING/RUNNING scans whose worker cadence was
 *     lost are re-enqueued, bounded by MAX_SCAN_RECOVERY_ATTEMPTS; exhausted
 *     scans are failed visibly instead of lingering forever.
 *
 *  4. Scan findings ingestion (gap 3/gap 6): COMPLETED scans with findings
 *     whose ingestion job was lost are re-enqueued — the findings are read
 *     back from the persisted artifact, so nothing is re-derived or lost.
 */

export const MAX_WEBHOOK_ENQUEUE_ATTEMPTS = 5;

/** Events newer than this are still waiting for their initial hand-off. */
export const WEBHOOK_RECOVERY_DELAY_MS = 2 * 60 * 1000;

/** Executions whose status has not changed for this long count as stale. */
export const EXECUTION_STALE_MS = 2 * 60 * 1000;

/** How many times a lost scan may be re-enqueued before it is failed. */
export const MAX_SCAN_RECOVERY_ATTEMPTS = 3;

/** Non-terminal scans whose status has not changed for this long are stale. */
export const SCAN_STALE_MS = 2 * 60 * 1000;

/** Fresh completions are still waiting for their initial ingestion hand-off. */
export const SCAN_INGESTION_RECOVERY_DELAY_MS = 60 * 1000;

export interface RecoverySweepResult {
  webhookEventsReenqueued: number;
  webhookEventsFailed: number;
  executionsRequeued: number;
  scansRequeued: number;
  scansFailed: number;
  ingestionsRequeued: number;
}

export async function runRecoverySweep(support: {
  db: WorkerSupport["db"];
  executions: ExecutionService;
  enqueue: EnqueueJob;
}): Promise<RecoverySweepResult> {
  const result: RecoverySweepResult = {
    webhookEventsReenqueued: 0,
    webhookEventsFailed: 0,
    executionsRequeued: 0,
    scansRequeued: 0,
    scansFailed: 0,
    ingestionsRequeued: 0,
  };

  // 1. Webhook event recovery.
  const olderThan = new Date(Date.now() - WEBHOOK_RECOVERY_DELAY_MS);
  const pending = await support.db.webhookEvents.listPendingEnqueue(olderThan, 50);
  for (const event of pending) {
    const attempts = (event.enqueueAttempts ?? 0) + 1;
    if (attempts > MAX_WEBHOOK_ENQUEUE_ATTEMPTS) {
      await support.db.webhookEvents.markStatus(event.id, "FAILED");
      await support.db.webhookEvents.recordError(
        event.id,
        `enqueue attempts exceeded ${MAX_WEBHOOK_ENQUEUE_ATTEMPTS} — event was never handed to the queue`,
      );
      result.webhookEventsFailed += 1;
      getLogger().warn({ webhookEventId: event.id }, "webhook recovery: enqueue attempts exhausted");
      continue;
    }
    try {
      await support.enqueue({
        queue: "scm-processing",
        data: {
          webhookEventId: event.id,
          tenantId: event.tenantId,
          integrationId: event.integrationId,
        },
      });
      await support.db.webhookEvents.markEnqueued(event.id, new Date(), attempts);
      result.webhookEventsReenqueued += 1;
    } catch (err) {
      await support.db.webhookEvents.recordError(
        event.id,
        `recovery enqueue failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      getLogger().warn(
        { webhookEventId: event.id, err: (err as Error).message },
        "webhook recovery: enqueue failed (will retry next sweep)",
      );
    }
  }

  // 2. Execution reconciliation.
  result.executionsRequeued = await support.executions.reconcileStale({
    olderThanMs: EXECUTION_STALE_MS,
    limit: 50,
  });

  // 3. Security scan recovery (gap 6): lost PENDING/RUNNING scan jobs.
  const staleScans = await support.db.securityScans.listStaleNonTerminal(
    new Date(Date.now() - SCAN_STALE_MS),
    50,
  );
  for (const scan of staleScans) {
    const attempts = await support.db.securityScans.bumpRecovery(scan.id);
    if (attempts > MAX_SCAN_RECOVERY_ATTEMPTS) {
      // Fail visibly instead of letting the scan rot in PENDING/RUNNING.
      await support.db.securityScans.update(scan.id, {
        status: "FAILED",
        outcome: "FAILED",
        errorMessage: `scan recovery exceeded ${MAX_SCAN_RECOVERY_ATTEMPTS} re-enqueue attempts`,
        finishedAt: new Date(),
      });
      result.scansFailed += 1;
      getLogger().warn(
        { scanId: scan.id },
        "scan recovery: re-enqueue attempts exhausted — scan failed",
      );
      continue;
    }
    try {
      await support.enqueue({
        queue: "security-scans",
        data: { scanId: scan.id, tenantId: scan.tenantId },
      });
      result.scansRequeued += 1;
    } catch (err) {
      getLogger().warn(
        { scanId: scan.id, err: err instanceof Error ? err.message : String(err) },
        "scan recovery: enqueue failed (will retry next sweep)",
      );
    }
  }

  // 4. Findings ingestion recovery (gap 3/gap 6): COMPLETED scans whose
  // ingestion job was lost. The processor reads the persisted artifact, so
  // re-enqueuing is safe and idempotent.
  const unIngested = await support.db.securityScans.listCompletedUnIngested(50);
  for (const scan of unIngested) {
    const finishedAt = scan.finishedAt ?? scan.updatedAt;
    if (Date.now() - finishedAt.getTime() < SCAN_INGESTION_RECOVERY_DELAY_MS) {
      continue; // initial hand-off may still be in flight
    }
    // Bound re-enqueue storms: a COMPLETED scan whose artifact is missing
    // (pre-gap-3 legacy record) can never ingest, so stop after the cap.
    const attempts = await support.db.securityScans.bumpRecovery(scan.id);
    if (attempts > MAX_SCAN_RECOVERY_ATTEMPTS) {
      getLogger().warn(
        { scanId: scan.id },
        "ingestion recovery: re-enqueue attempts exhausted — findings remain on the scan record",
      );
      continue;
    }
    try {
      await support.enqueue({
        queue: "scan-ingestion",
        data: { scanId: scan.id, tenantId: scan.tenantId },
      });
      result.ingestionsRequeued += 1;
    } catch (err) {
      getLogger().warn(
        { scanId: scan.id, err: err instanceof Error ? err.message : String(err) },
        "ingestion recovery: enqueue failed (will retry next sweep)",
      );
    }
  }

  if (
    result.webhookEventsReenqueued > 0 ||
    result.webhookEventsFailed > 0 ||
    result.executionsRequeued > 0 ||
    result.scansRequeued > 0 ||
    result.scansFailed > 0 ||
    result.ingestionsRequeued > 0
  ) {
    getLogger().info(result, "recovery sweep completed");
  }
  return result;
}

/** Schedules the sweep on an interval; returns the handle for shutdown. */
export function startRecoverySweep(
  support: {
    db: WorkerSupport["db"];
    executions: ExecutionService;
    enqueue: EnqueueJob;
  },
  intervalMs: number,
): NodeJS.Timeout {
  const sweep = () => {
    void runRecoverySweep(support).catch((err: unknown) => {
      getLogger().warn(
        { err: err instanceof Error ? err.message : String(err) },
        "recovery sweep failed (will retry next interval)",
      );
    });
  };
  void sweep(); // run once at startup
  return setInterval(sweep, intervalMs);
}
