import type {
  SecurityFindingService,
  SecurityNotificationService,
  WorkerSupport,
} from "@premortem/api/worker-support";
import { getLogger } from "./logger";

/**
 * Retention sweeps (B9): bounded, idempotent cleanup loops that run at worker
 * startup and then on a daily interval.
 *
 *  1. Findings: findings whose lastSeenAt is older than the retention window
 *     are purged per tenant (audited by SecurityFindingService.purgeRetention).
 *
 *  2. Notifications: terminal outbox entries (SENT/FAILED) older than the
 *     retention window are purged per tenant (audited by
 *     SecurityNotificationService.purgeRetention). PENDING entries are never
 *     purged.
 *
 * Both services audit removals, so retention is observable in the audit log.
 */

export interface RetentionSweepResult {
  findingsPurged: number;
  notificationsPurged: number;
  tenantsSwept: number;
}

export async function runRetentionSweeps(
  support: {
    db: WorkerSupport["db"];
    securityFindings: SecurityFindingService;
    notifications: SecurityNotificationService;
  },
  opts: { findingsRetentionDays: number; notificationRetentionDays: number },
): Promise<RetentionSweepResult> {
  const result: RetentionSweepResult = {
    findingsPurged: 0,
    notificationsPurged: 0,
    tenantsSwept: 0,
  };
  const findingsCutoff = new Date(
    Date.now() - opts.findingsRetentionDays * 24 * 60 * 60 * 1000,
  );
  const notificationsCutoff = new Date(
    Date.now() - opts.notificationRetentionDays * 24 * 60 * 60 * 1000,
  );

  const { items: tenants } = await support.db.tenants.list({ skip: 0, limit: 100 });
  for (const tenant of tenants) {
    if (tenant.status !== "ACTIVE") continue;
    result.tenantsSwept += 1;
    try {
      result.findingsPurged += await support.securityFindings.purgeRetention(
        tenant.id,
        findingsCutoff,
      );
    } catch (err) {
      getLogger().warn(
        { tenantId: tenant.id, err: err instanceof Error ? err.message : String(err) },
        "retention sweep: findings purge failed for tenant (will retry next interval)",
      );
    }
    try {
      result.notificationsPurged += await support.notifications.purgeRetention(
        tenant.id,
        notificationsCutoff,
      );
    } catch (err) {
      getLogger().warn(
        { tenantId: tenant.id, err: err instanceof Error ? err.message : String(err) },
        "retention sweep: notification purge failed for tenant (will retry next interval)",
      );
    }
  }

  if (result.findingsPurged > 0 || result.notificationsPurged > 0) {
    getLogger().info(result, "retention sweep completed");
  }
  return result;
}

/** Schedules the retention sweeps on a daily interval; returns the handle. */
export function startRetentionSweeps(
  support: {
    db: WorkerSupport["db"];
    securityFindings: SecurityFindingService;
    notifications: SecurityNotificationService;
  },
  opts: { findingsRetentionDays: number; notificationRetentionDays: number },
  intervalMs: number,
): NodeJS.Timeout {
  const sweep = () => {
    void runRetentionSweeps(support, opts).catch((err: unknown) => {
      getLogger().warn(
        { err: err instanceof Error ? err.message : String(err) },
        "retention sweep failed (will retry next interval)",
      );
    });
  };
  void sweep(); // run once at startup
  return setInterval(sweep, intervalMs);
}
