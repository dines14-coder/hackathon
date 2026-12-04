import { JobsOptions, Queue } from "bullmq";
import { QueueName } from "@premortem/shared";
import { getRedis } from "./db/redis";
import { EnqueueJob } from "./queue";

/**
 * BullMQ producer wired into the API process (B2). The API only ever
 * produces jobs — isolated workers in apps/worker consume them. Queue
 * instances are created lazily against the shared ioredis client; when
 * Redis is down, `add` rejects and callers fail loudly instead of silently
 * dropping work.
 */
const queues = new Map<QueueName, Queue>();

function queueFor(name: QueueName): Queue {
  let queue = queues.get(name);
  if (!queue) {
    queue = new Queue(name, { connection: getRedis() });
    queues.set(name, queue);
  }
  return queue;
}

/**
 * Bounded retries for scan execution (B9): checkout network failures are
 * retryable, so the job gets 2 attempts with exponential backoff. Attempts
 * are job-level options in BullMQ v5 — the consumer's WorkerOptions cannot
 * carry them.
 */
const SCAN_JOB_OPTIONS: Partial<JobsOptions> = {
  attempts: 2,
  backoff: { type: "exponential", delay: 10_000 },
};

export const enqueueJob: EnqueueJob = async ({ queue, data, delayMs }) => {
  const options: JobsOptions = {};
  if (delayMs) options.delay = delayMs;
  if (queue === "security-scans") {
    Object.assign(options, SCAN_JOB_OPTIONS);
  }
  await queueFor(queue).add(queue, data, options);
};
