import { describe, expect, it, vi } from "vitest";
import type { Job } from "bullmq";
import {
  EnqueueJob,
  ExecutionService,
  WorkerSupport,
} from "@premortem/api/worker-support";
import { ConnectorError } from "@premortem/connectors";
import { WebhookEventStatus } from "@premortem/shared";
import {
  CI_POLL_DELAY_MS,
  ciEventsProcessor,
  ProcessorSupport,
  processedQueueNames,
  scmProcessingProcessor,
} from "./processors";

/**
 * Processor unit tests (spec Task 7): idempotency, tenant payload
 * validation, retry semantics and honest bounded re-polling. The support
 * object is stubbed — processors only depend on the ports they consume.
 */

type WebhookEventsRepo = WorkerSupport["db"]["webhookEvents"];

function stubSupport(overrides: {
  webhookEvents?: Partial<WebhookEventsRepo>;
  executions?: Partial<ExecutionService>;
}): ProcessorSupport {
  return {
    db: {
      webhookEvents: {
        findById: vi.fn(),
        markStatus: vi.fn(),
        ...overrides.webhookEvents,
      },
    } as unknown as WorkerSupport["db"],
    executions: {
      triggerFromWebhook: vi.fn(),
      sync: vi.fn(),
      ...overrides.executions,
    } as unknown as ExecutionService,
    enqueue: vi.fn() as unknown as EnqueueJob,
  };
}

const jobOf = (data: Record<string, unknown>): Job => ({ id: "job-1", data }) as unknown as Job;

const webhookEvent = {
  id: "webhook-1",
  tenantId: "tenant-1",
  integrationId: "integration-1",
  eventType: "push",
  status: "RECEIVED" as WebhookEventStatus,
  metadata: { repo: "hemas/payments", branch: "main", commitSha: "abc123def" },
  createdAt: new Date(),
};

describe("ciEventsProcessor", () => {
  it("re-polls with a delay while the execution stays RUNNING", async () => {
    const support = stubSupport({
      executions: {
        sync: vi.fn().mockResolvedValue({ status: "RUNNING" }),
      } as unknown as Partial<ExecutionService>,
    });
    await ciEventsProcessor(support, jobOf({ tenantId: "t1", executionId: "e1", pollCount: 2 }));

    expect(support.executions.sync).toHaveBeenCalledWith("t1", "e1", { pollCount: 2 });
    expect(support.enqueue).toHaveBeenCalledWith({
      queue: "ci-events",
      data: { tenantId: "t1", executionId: "e1", pollCount: 3 },
      delayMs: CI_POLL_DELAY_MS,
    });
  });

  it("stops polling once the execution is terminal", async () => {
    const support = stubSupport({
      executions: {
        sync: vi.fn().mockResolvedValue({ status: "SUCCEEDED" }),
      } as unknown as Partial<ExecutionService>,
    });
    await ciEventsProcessor(support, jobOf({ tenantId: "t1", executionId: "e1", pollCount: 5 }));
    expect(support.enqueue).not.toHaveBeenCalled();
  });

  it("stops polling at the sync window cap", async () => {
    const support = stubSupport({
      executions: {
        sync: vi.fn().mockResolvedValue({ status: "RUNNING" }),
      } as unknown as Partial<ExecutionService>,
    });
    await ciEventsProcessor(support, jobOf({ tenantId: "t1", executionId: "e1", pollCount: 120 }));
    expect(support.enqueue).not.toHaveBeenCalled();
  });

  it("rejects jobs missing the tenant-scoped payload", async () => {
    const support = stubSupport({});
    await expect(
      ciEventsProcessor(support, jobOf({ executionId: "e1" })),
    ).rejects.toThrow(/tenantId/);
  });
});

describe("scmProcessingProcessor", () => {
  it("verifies, auto-triggers matching pipelines and marks PROCESSED", async () => {
    const findById = vi.fn().mockResolvedValue(webhookEvent);
    const markStatus = vi.fn().mockResolvedValue(undefined);
    const triggerFromWebhook = vi.fn().mockResolvedValue([{ id: "exec-1" }]);
    const support = stubSupport({
      webhookEvents: { findById, markStatus },
      executions: { triggerFromWebhook } as unknown as Partial<ExecutionService>,
    });

    await scmProcessingProcessor(
      support,
      jobOf({ webhookEventId: "webhook-1", tenantId: "tenant-1", integrationId: "integration-1" }),
    );

    expect(markStatus).toHaveBeenNthCalledWith(1, "webhook-1", "VERIFIED");
    expect(triggerFromWebhook).toHaveBeenCalledWith(
      "tenant-1",
      {
        eventType: "push",
        integrationId: "integration-1",
        metadata: webhookEvent.metadata,
      },
      expect.objectContaining({ id: "system" }),
    );
    expect(markStatus).toHaveBeenNthCalledWith(2, "webhook-1", "PROCESSED");
  });

  it("is idempotent for already-processed events", async () => {
    const findById = vi
      .fn()
      .mockResolvedValue({ ...webhookEvent, status: "PROCESSED" as WebhookEventStatus });
    const markStatus = vi.fn();
    const support = stubSupport({ webhookEvents: { findById, markStatus } });

    await scmProcessingProcessor(
      support,
      jobOf({ webhookEventId: "webhook-1", tenantId: "t1", integrationId: "i1" }),
    );
    expect(markStatus).not.toHaveBeenCalled();
    expect(support.executions.triggerFromWebhook).not.toHaveBeenCalled();
  });

  it("ignores unknown events without crashing", async () => {
    const findById = vi.fn().mockResolvedValue(null);
    const markStatus = vi.fn();
    const support = stubSupport({ webhookEvents: { findById, markStatus } });

    await expect(
      scmProcessingProcessor(
        support,
        jobOf({ webhookEventId: "gone", tenantId: "t1", integrationId: "i1" }),
      ),
    ).resolves.toBeUndefined();
    expect(markStatus).not.toHaveBeenCalled();
  });

  it("rethrows retryable provider errors for BullMQ retries", async () => {
    const findById = vi.fn().mockResolvedValue(webhookEvent);
    const markStatus = vi.fn();
    const support = stubSupport({
      webhookEvents: { findById, markStatus },
      executions: {
        triggerFromWebhook: vi
          .fn()
          .mockRejectedValue(new ConnectorError("RATE_LIMITED", "slow down", 429, true)),
      } as unknown as Partial<ExecutionService>,
    });

    await expect(
      scmProcessingProcessor(
        support,
        jobOf({ webhookEventId: "webhook-1", tenantId: "t1", integrationId: "i1" }),
      ),
    ).rejects.toThrow(/slow down/);
    // Retryable: the event stays VERIFIED for the next attempt.
    expect(markStatus).not.toHaveBeenCalledWith("webhook-1", "FAILED");
  });

  it("marks FAILED on terminal errors without crashing the worker", async () => {
    const findById = vi.fn().mockResolvedValue(webhookEvent);
    const markStatus = vi.fn();
    const support = stubSupport({
      webhookEvents: { findById, markStatus },
      executions: {
        triggerFromWebhook: vi
          .fn()
          .mockRejectedValue(new ConnectorError("AUTH_FAILED", "bad token", 401)),
      } as unknown as Partial<ExecutionService>,
    });

    await expect(
      scmProcessingProcessor(
        support,
        jobOf({ webhookEventId: "webhook-1", tenantId: "t1", integrationId: "i1" }),
      ),
    ).resolves.toBeUndefined();
    expect(markStatus).toHaveBeenCalledWith("webhook-1", "FAILED");
  });

  it("rejects jobs missing the tenant-scoped payload", async () => {
    const support = stubSupport({});
    await expect(
      scmProcessingProcessor(support, jobOf({ webhookEventId: "webhook-1" })),
    ).rejects.toThrow(/missing payload fields/);
  });
});

describe("processedQueueNames", () => {
  it("lists exactly the Phase 2 wired queues", () => {
    expect(processedQueueNames().sort()).toEqual(["ci-events", "scm-processing"]);
  });
});
