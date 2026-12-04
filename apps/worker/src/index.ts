import "dotenv/config";
import Redis from "ioredis";
import { buildWorkerSupport, EnqueueJob } from "@premortem/api/worker-support";
import { loadConfig } from "./config";
import { createHealthServer } from "./healthServer";
import { createLogger, getLogger } from "./logger";
import { registerProcessors } from "./processors";
import { buildQueue, queueRegistry } from "./queues";

/**
 * Pre-Mortem AI background worker (spec Task 5).
 *
 * Boots the shared domain services from @premortem/api/worker-support (same
 * repositories, secret store and execution service as the API), connects to
 * Redis (the BullMQ broker) and registers the Phase 2 processors:
 * `scm-processing` (webhook ingestion → pipeline auto-trigger) and
 * `ci-events` (real CI run sync with bounded re-polling). MongoDB is required
 * — processors read and write persisted state only.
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
        enqueue: (async ({ queue, data, delayMs }) => {
          await buildQueue(queue, redis).add(queue, data, delayMs ? { delay: delayMs } : {});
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
    { db: support.db, executions: support.executions, enqueue: support.enqueue },
    redis,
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
      "worker started (Phase 2 processors registered)",
    );
  });

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    log.info({ signal }, "shutting down");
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
