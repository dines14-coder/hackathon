import { Job, Worker } from "bullmq";
import { QueueName, TERMINAL_EXECUTION_STATUSES } from "@premortem/shared";
import {
  EnqueueJob,
  ExecutionService,
  MAX_SYNC_POLLS,
  SecurityFindingService,
  SecurityNotificationService,
  SecurityScanService,
  WorkerSupport,
} from "@premortem/api/worker-support";
import type { SecretStore } from "@premortem/api/worker-support";
import { ConnectorError } from "@premortem/connectors";
import Redis from "ioredis";
import { getLogger } from "./logger";
import { notificationDeliveryProcessor } from "./notificationDeliveryProcessor";
import { scanIngestionProcessor } from "./scanIngestionProcessor";
import { securityScanProcessor } from "./securityScanProcessor";

/**
 * BullMQ processors (spec Task 5). Every processor is tenant-scoped by the
 * job payload, idempotent, and bounded: retryable provider failures are
 * rethrown so BullMQ retries them; non-retryable failures are recorded on
 * the persisted entity and swallowed — a failed external integration must
 * never crash the worker.
 */

const SYSTEM_ACTOR = {
  id: "system",
  email: "system@premortem.local",
  role: "SYSTEM",
};

/** Re-poll delay for still-running CI executions. */
export const CI_POLL_DELAY_MS = 30_000;

export interface ProcessorSupport {
  db: WorkerSupport["db"];
  executions: ExecutionService;
  securityScans: SecurityScanService;
  securityFindings: SecurityFindingService;
  notifications: SecurityNotificationService;
  secrets: SecretStore;
  enqueue: EnqueueJob;
}

/**
 * CI execution sync: refreshes one execution from the real provider and, when
 * it is still in flight (RUNNING or CANCELLING — a requested cancellation is
 * only reflected once the provider confirms it), re-queues itself with a
 * delay. The window cap is enforced inside ExecutionService.sync (honest
 * UNKNOWN on exhaustion) — this processor only drives the polling cadence.
 */
export async function ciEventsProcessor(
  support: ProcessorSupport,
  job: Job,
): Promise<void> {
  const { tenantId, executionId, pollCount } = job.data as {
    tenantId: string;
    executionId: string;
    pollCount?: number;
  };
  if (!tenantId || !executionId) {
    throw new Error(`invalid ci-events job ${job.id}: missing tenantId/executionId`);
  }
  const count = typeof pollCount === "number" ? pollCount : 0;
  const result = await support.executions.sync(tenantId, executionId, { pollCount: count });
  if (!TERMINAL_EXECUTION_STATUSES.includes(result.status) && count < MAX_SYNC_POLLS) {
    await support.enqueue({
      queue: "ci-events",
      data: { tenantId, executionId, pollCount: count + 1 },
      delayMs: CI_POLL_DELAY_MS,
    });
  }
}

/**
 * SCM webhook ingestion: marks the event VERIFIED, auto-triggers every
 * PUBLISHED pipeline whose trigger matches the event (repo/branch/
 * integrationId filters honored), then marks the event PROCESSED. Retryable
 * provider errors propagate to BullMQ's retry policy; terminal failures mark
 * the event FAILED without crashing the worker.
 */
export async function scmProcessingProcessor(
  support: ProcessorSupport,
  job: Job,
): Promise<void> {
  const { webhookEventId, tenantId, integrationId } = job.data as {
    webhookEventId: string;
    tenantId: string;
    integrationId: string;
  };
  if (!webhookEventId || !tenantId || !integrationId) {
    throw new Error(`invalid scm-processing job ${job.id}: missing payload fields`);
  }
  const event = await support.db.webhookEvents.findById(webhookEventId);
  if (!event) {
    getLogger().warn({ webhookEventId }, "scm-processing: webhook event not found");
    return;
  }
  if (event.status === "PROCESSED") {
    return; // idempotent re-delivery
  }
  // Ownership (A2.6): the job payload must match the persisted event — a
  // mislabeled job can never trigger another tenant's pipelines.
  if (event.tenantId !== tenantId || event.integrationId !== integrationId) {
    getLogger().warn(
      { webhookEventId, jobTenantId: tenantId, eventTenantId: event.tenantId },
      "scm-processing: tenant/integration mismatch — refusing to process",
    );
    await support.db.webhookEvents.markStatus(webhookEventId, "FAILED");
    await support.db.webhookEvents.recordError(
      webhookEventId,
      "tenant/integration mismatch between job payload and persisted event",
    );
    return;
  }
  try {
    await support.db.webhookEvents.markStatus(webhookEventId, "VERIFIED");
    const started = await support.executions.triggerFromWebhook(
      event.tenantId,
      {
        eventType: event.eventType,
        integrationId,
        metadata: event.metadata,
        sourceEventId: event.id,
      },
      SYSTEM_ACTOR,
    );
    await support.db.webhookEvents.markStatus(webhookEventId, "PROCESSED");
    getLogger().info(
      { webhookEventId, eventType: event.eventType, executionsStarted: started.length },
      "scm webhook processed",
    );
  } catch (err) {
    if (err instanceof ConnectorError && err.retryable) {
      throw err; // BullMQ retry with backoff
    }
    await support.db.webhookEvents.markStatus(webhookEventId, "FAILED");
    getLogger().warn(
      { webhookEventId, err: err instanceof Error ? err.message : String(err) },
      "scm webhook processing failed permanently",
    );
  }
}

/**
 * Registers BullMQ workers for the queues that have real processors:
 * `ci-events` (execution sync), `scm-processing` (webhook ingestion +
 * pipeline auto-trigger), `security-scans` (Phase 3 isolated scanner
 * execution), `scan-ingestion` (findings ingestion) and
 * `notification-delivery` (B7 outbox emails). All other queues remain
 * declared but idle until their source systems land.
 */
export function registerProcessors(support: ProcessorSupport, redis: Redis): Worker[] {
  const workers: Worker[] = [];
  const options = {
    connection: redis,
    concurrency: 4,
    attempts: 3,
    backoff: { type: "exponential", delay: 5_000 },
  };

  workers.push(
    new Worker("scm-processing", async (job) => scmProcessingProcessor(support, job), options),
  );
  workers.push(
    new Worker("ci-events", async (job) => ciEventsProcessor(support, job), options),
  );
  workers.push(
    new Worker(
      "security-scans",
      async (job) =>
        securityScanProcessor(
          {
            db: support.db,
            securityScans: support.securityScans,
            secrets: support.secrets,
            enqueue: support.enqueue,
          },
          job,
        ),
      {
        connection: redis,
        // One checkout + scanner process at a time: scanner binaries are
        // heavy, and scans must never contend for resources (B9 limits).
        // Retry policy (attempts/backoff) is a JOB-level option in BullMQ
        // v5, set by the producing side — the API producer applies
        // attempts: 2 with exponential backoff for security-scans.
        concurrency: 1,
      },
    ),
  );
  workers.push(
    new Worker(
      "scan-ingestion",
      async (job) =>
        scanIngestionProcessor(
          { db: support.db, securityFindings: support.securityFindings },
          job,
        ),
      {
        connection: redis,
        // Findings upserts are cheap relative to scans; two in flight is
        // plenty. Retries are job-level (producer sets attempts: 3).
        concurrency: 2,
      },
    ),
  );
  workers.push(
    new Worker(
      "notification-delivery",
      async (job) =>
        notificationDeliveryProcessor({ notifications: support.notifications }, job),
      {
        connection: redis,
        // Retry policy lives inside SecurityNotificationService.deliver:
        // bounded persisted attempts + self re-enqueue. BullMQ retries are
        // intentionally off so attempts never double-count.
        concurrency: 4,
      },
    ),
  );

  for (const worker of workers) {
    worker.on("failed", (job, err) => {
      getLogger().warn(
        { queue: worker.name, jobId: job?.id, err: err.message },
        "job failed",
      );
    });
  }
  return workers;
}

/** Queue names with a live processor (for the health registry). */
export function processedQueueNames(): QueueName[] {
  return [
    "scm-processing",
    "ci-events",
    "security-scans",
    "scan-ingestion",
    "notification-delivery",
  ];
}
