import { JobsOptions, Queue } from "bullmq";
import { QUEUE_NAMES, QueueName } from "@premortem/shared";
import Redis from "ioredis";

export interface QueueRegistryEntry {
  name: QueueName;
  /** True once a processor is registered (Phase 2+). */
  processor: boolean;
}

/**
 * The full job-queue registry shared with the API via @premortem/shared.
 * Wired processors: SCM webhook ingestion, CI execution sync, security scan
 * execution, scan findings ingestion and notification delivery (B7), plus the
 * Phase 6 observability processors (alert rule evaluation, dependency
 * checks, notification delivery). The remaining queues stay declared until
 * their source systems land.
 */
export function queueRegistry(): QueueRegistryEntry[] {
  return QUEUE_NAMES.map((name) => ({
    name,
    processor:
      name === "scm-processing" ||
      name === "ci-events" ||
      name === "security-scans" ||
      name === "scan-ingestion" ||
      name === "monitoring-correlation" ||
      name === "dependency-checks" ||
      name === "notification-delivery",
  }));
}

/**
 * Job-level options for queues the worker itself produces to. Findings
 * ingestion gets bounded retries — persistence hiccups must not drop real
 * scanner results (B9); the processor is idempotent so retries are safe.
 * Notification delivery gets NO BullMQ retries: the service persists each
 * attempt and re-enqueues bounded retries itself (B7).
 */
export function jobOptions(queue: QueueName, delayMs?: number): JobsOptions {
  const options: JobsOptions = {};
  if (delayMs) options.delay = delayMs;
  if (queue === "security-scans") {
    // Mirrors the API producer (queueProducer.ts): checkout network failures
    // are retryable, so scans get 2 attempts with exponential backoff. The
    // processor is idempotent (terminal scans are never re-run).
    Object.assign(options, {
      attempts: 2,
      backoff: { type: "exponential", delay: 10_000 },
    });
  }
  if (queue === "scan-ingestion") {
    Object.assign(options, {
      attempts: 3,
      backoff: { type: "exponential", delay: 5_000 },
    });
  }
  if (queue === "notification-delivery") {
    Object.assign(options, { attempts: 1 });
  }
  return options;
}

/**
 * Builds a BullMQ queue for a named channel. Accepts a shared ioredis client
 * so processors do not need one connection per queue.
 */
export function buildQueue(name: QueueName, client: Redis): Queue {
  return new Queue(name, { connection: client });
}
