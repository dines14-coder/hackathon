import type { SecurityNotificationService } from "@premortem/api/worker-support";
import { getLogger } from "./logger";

/**
 * Security notification sweeps (B7). Two bounded, idempotent loops that run
 * at worker startup and then on an interval:
 *
 *  1. Remediation overdue: open findings (OPEN/CONFIRMED) older than
 *     REMEDIATION_OVERDUE_DAYS produce a REMEDIATION_OVERDUE outbox event
 *     (deduped per finding per month).
 *
 *  2. Accepted-risk expiry: WONT_FIX/FALSE_POSITIVE findings whose
 *     acceptedRiskExpiresAt has passed produce an ACCEPTED_RISK_EXPIRY
 *     outbox event (deduped per finding per expiry timestamp).
 *
 *  3. Lost delivery jobs: PENDING outbox entries whose enqueue/delivery
 *     cadence was lost (broker outage, worker restart) are re-enqueued.
 *
 * All events land in the outbox via SecurityNotificationService.notify and
 * are only ever marked SENT after the real provider accepts the email.
 */

export interface NotificationSweepResult {
  remediationOverdueCreated: number;
  acceptedRiskExpiryCreated: number;
  pendingDeliveryRequeued: number;
}

export async function runNotificationSweeps(support: {
  notifications: SecurityNotificationService;
}): Promise<NotificationSweepResult> {
  const result: NotificationSweepResult = {
    remediationOverdueCreated: 0,
    acceptedRiskExpiryCreated: 0,
    pendingDeliveryRequeued: 0,
  };

  try {
    const overdue = await support.notifications.sweepRemediationOverdue();
    result.remediationOverdueCreated = overdue.created;
  } catch (err) {
    getLogger().warn(
      { err: err instanceof Error ? err.message : String(err) },
      "notification sweep: remediation-overdue failed (will retry next interval)",
    );
  }

  try {
    const expiry = await support.notifications.sweepAcceptedRiskExpiry();
    result.acceptedRiskExpiryCreated = expiry.created;
  } catch (err) {
    getLogger().warn(
      { err: err instanceof Error ? err.message : String(err) },
      "notification sweep: accepted-risk-expiry failed (will retry next interval)",
    );
  }

  try {
    result.pendingDeliveryRequeued = await runPendingDeliverySweep(support);
  } catch (err) {
    getLogger().warn(
      { err: err instanceof Error ? err.message : String(err) },
      "notification sweep: pending delivery failed (will retry next interval)",
    );
  }

  if (
    result.remediationOverdueCreated > 0 ||
    result.acceptedRiskExpiryCreated > 0 ||
    result.pendingDeliveryRequeued > 0
  ) {
    getLogger().info(result, "notification sweeps completed");
  }
  return result;
}

/** Schedules the notification sweeps on an interval; returns the handle. */
export function startNotificationSweeps(
  support: { notifications: SecurityNotificationService },
  intervalMs: number,
): NodeJS.Timeout {
  const sweep = () => {
    void runNotificationSweeps(support).catch((err: unknown) => {
      getLogger().warn(
        { err: err instanceof Error ? err.message : String(err) },
        "notification sweeps failed (will retry next interval)",
      );
    });
  };
  void sweep(); // run once at startup
  return setInterval(sweep, intervalMs);
}

/**
 * Lost-delivery repair (gap 10): re-enqueues PENDING outbox entries whose
 * delivery job was lost (broker outage, worker restart). Run on its own,
 * faster cadence than the finding-based sweeps so emails recover within
 * minutes instead of waiting for the hourly sweep.
 */
export async function runPendingDeliverySweep(support: {
  notifications: SecurityNotificationService;
}): Promise<number> {
  // Entries whose delivery job was lost (older than the retry delay).
  const olderThan = new Date(Date.now() - 2 * 60 * 1000);
  return support.notifications.sweepPendingDelivery(olderThan, 50);
}

/** Schedules only the pending-delivery repair sweep; returns the handle. */
export function startPendingDeliverySweep(
  support: { notifications: SecurityNotificationService },
  intervalMs: number,
): NodeJS.Timeout {
  const sweep = () => {
    void runPendingDeliverySweep(support).catch((err: unknown) => {
      getLogger().warn(
        { err: err instanceof Error ? err.message : String(err) },
        "pending-delivery sweep failed (will retry next interval)",
      );
    });
  };
  void sweep(); // run once at startup
  return setInterval(sweep, intervalMs);
}
