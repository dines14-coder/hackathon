import { QueueName } from "@premortem/shared";

/**
 * Generic queue producer contract (spec Task 5). The API only ever talks to
 * the broker through this one-way port: BullMQ producers in production, fakes
 * in tests. Jobs are fire-and-forget from the request path — asynchronous
 * failures are handled by the worker's retry policy, never by the caller.
 */
export type EnqueueJob = (job: {
  queue: QueueName;
  data: Record<string, unknown>;
  /** BullMQ job option — process after this delay (ms). */
  delayMs?: number;
}) => Promise<void>;
