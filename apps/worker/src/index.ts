import "dotenv/config";
import Redis from "ioredis";
import { buildWorkerSupport, EnqueueJob } from "@premortem/api/worker-support";
import { loadConfig } from "./config";
import { createHealthServer } from "./healthServer";
import { createLogger, getLogger } from "./logger";
import { startNotificationSweeps, startPendingDeliverySweep } from "./notificationSweeps";
import { registerProcessors } from "./processors";
import { buildQueue, jobOptions, queueRegistry } from "./queues";
import { startRecoverySweep } from "./recovery";
import { startRetentionSweeps } from "./retentionSweeps";

/**
 * Pre-Mortem AI background worker (spec Task 5).
 *
 * Boots the shared domain services from @premortem/api/worker-support (same
 * repositories, secret store and execution service as the API), connects to
 * Redis (the BullMQ broker) and registers the processors:
 * `scm-processing` (webhook ingestion → pipeline auto-trigger),
 * `ci-events` (real CI run sync with bounded re-polling),
 * `security-scans` (Phase 3 isolated scanner execution),
 * `scan-ingestion` (findings normalization) and
 * `notification-delivery` (B7 outbox email delivery). MongoDB is required —
 * processors read and write persisted state only.
 */
async function main(): Promise<void> {
  const config = loadConfig();
  createLogger(config.LOG_LEVEL);
  const log = getLogger();

  const redis = new Redis(config.REDIS_URL, {
    lazyConnect: true,
    // BullMQ workers use blocking commands — ioredis must keep retrying them.
    maxRetriesPerRequest: null,
    enableOfflineQueue: false,
  });
  redis.on("error", (err) => {
    log.warn({ err: err.message }, "redis error (worker degraded)");
  });
  await redis.connect().catch(() => {
    log.warn("redis unavailable — health will report degraded");
  });

  // MongoDB is required. Retry briefly for slow container startups.
  let support;
  for (let attempt = 1; attempt <= 5; attempt++) {
    try {
      support = await buildWorkerSupport({
        mongoUri: config.MONGODB_URI,
        secretEncryptionKey: config.SECRET_ENCRYPTION_KEY,
        notificationProviderUrl: config.NOTIFICATION_PROVIDER_URL,
        notificationProviderToken: config.NOTIFICATION_PROVIDER_TOKEN,
        notificationFromEmail: config.NOTIFICATION_FROM_EMAIL,
        enqueue: (async ({ queue, data, delayMs }) => {
          await buildQueue(queue, redis).add(queue, data, jobOptions(queue, delayMs));
        }) satisfies EnqueueJob,
      });
      break;
    } catch (err) {
      log.warn(
        { attempt, err: (err as Error).message },
        "MongoDB not ready, retrying",
      );
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
  if (!support) {
    log.error("could not connect to MongoDB — exiting");
    process.exit(1);
  }

  const processors = registerProcessors(
    {
      db: support.db,
      executions: support.executions,
      securityScans: support.securityScans,
      securityFindings: support.securityFindings,
      notifications: support.notifications,
      secrets: support.secrets,
      enqueue: support.enqueue,
    },
    redis,
  );

  // Recovery sweep: re-enqueues lost webhook events and re-syncs stale
  // executions (bounded) — runs once at startup, then every minute.
  const recoveryTimer = startRecoverySweep(
    { db: support.db, executions: support.executions, enqueue: support.enqueue },
    60_000,
  );

  // B7 notification sweeps: overdue remediation and accepted-risk expiry —
  // once at startup, then hourly.
  const notificationSweepTimer = startNotificationSweeps(
    { notifications: support.notifications },
    60 * 60_000,
  );

  // Gap 10: lost delivery jobs recover on a fast cadence (every 5 minutes)
  // so emails are not stuck PENDING for up to an hour after an outage.
  const pendingDeliveryTimer = startPendingDeliverySweep(
    { notifications: support.notifications },
    5 * 60_000,
  );

  // B9 retention sweeps: purge aged findings and terminal notifications per
  // tenant (both audited) — once at startup, then daily.
  const retentionTimer = startRetentionSweeps(
    {
      db: support.db,
      securityFindings: support.securityFindings,
      notifications: support.notifications,
    },
    {
      findingsRetentionDays: config.FINDINGS_RETENTION_DAYS,
      notificationRetentionDays: config.NOTIFICATION_RETENTION_DAYS,
    },
    24 * 60 * 60_000,
  );

  const health = createHealthServer(config, redis);
  health.server.listen(config.WORKER_PORT, () => {
    log.info(
      {
        address: health.address(),
        queues: queueRegistry().map((entry) => ({
          name: entry.name,
          processor: entry.processor,
        })),
        processors: processors.map((w) => w.name),
      },
      "worker started (processors registered)",
    );
  });

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    log.info({ signal }, "shutting down");
    clearInterval(recoveryTimer);
    clearInterval(notificationSweepTimer);
    clearInterval(pendingDeliveryTimer);
    clearInterval(retentionTimer);
    await Promise.all(processors.map((w) => w.close().catch(() => undefined)));
    await health.close().catch(() => undefined);
    await support!.close().catch(() => undefined);
    await redis.quit().catch(() => undefined);
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
}

main().catch((err) => {
  // Logger may not exist yet — fall back to stderr before exiting.
  console.error("worker failed to start:", err);
  process.exit(1);
});
