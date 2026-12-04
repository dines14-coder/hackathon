import { Queue } from "bullmq";
import { QUEUE_NAMES, QueueName } from "@premortem/shared";
import Redis from "ioredis";

export interface QueueRegistryEntry {
  name: QueueName;
  /** True once a processor is registered (Phase 2+). */
  processor: boolean;
}

/**
 * The full job-queue registry shared with the API via @premortem/shared.
 * Phase 2 wires the SCM webhook ingestion and CI execution sync processors;
 * Phase 6 adds the observability processors (alert rule evaluation,
 * dependency checks, notification delivery). The remaining queues stay
 * declared until their source systems land.
 */
export function queueRegistry(): QueueRegistryEntry[] {
  return QUEUE_NAMES.map((name) => ({
    name,
    processor:
      name === "scm-processing" ||
      name === "ci-events" ||
      name === "monitoring-correlation" ||
      name === "dependency-checks" ||
      name === "notification-delivery",
  }));
}

/**
 * Builds a BullMQ queue for a named channel. Accepts a shared ioredis client
 * so processors do not need one connection per queue.
 */
export function buildQueue(name: QueueName, client: Redis): Queue {
  return new Queue(name, { connection: client });
}
