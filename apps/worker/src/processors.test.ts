import { describe, expect, it, vi } from "vitest";
import type { Job } from "bullmq";
import {
  AlertService,
  DependencyService,
  EnqueueJob,
  ExecutionService,
  NotificationService,
  SecurityFindingService,
  SecurityNotificationService,
  SecurityScanService,
  WorkerSupport,
} from "@premortem/api/worker-support";
import type { SecretStore } from "@premortem/api/worker-support";
import { ConnectorError } from "@premortem/connectors";
import { WebhookEventStatus } from "@premortem/shared";
import {
  CI_POLL_DELAY_MS,
  ciEventsProcessor,
  dependencyCheckProcessor,
  monitoringCorrelationProcessor,
  notificationDeliveryProcessor,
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
  alerts?: Partial<AlertService>;
  dependencies?: Partial<DependencyService>;
  notifications?: Partial<SecurityNotificationService>;
  alertNotifications?: Partial<NotificationService>;
}): ProcessorSupport {
  return {
    db: {
      webhookEvents: {
        findById: vi.fn(),
        markStatus: vi.fn(),
        recordError: vi.fn(),
        ...overrides.webhookEvents,
      },
    } as unknown as WorkerSupport["db"],
    executions: {
      triggerFromWebhook: vi.fn(),
      sync: vi.fn(),
      ...overrides.executions,
    } as unknown as ExecutionService,
    securityScans: {
      markStarted: vi.fn(),
      complete: vi.fn(),
      markFailed: vi.fn(),
    } as unknown as SecurityScanService,
    securityFindings: {
      ingest: vi.fn(),
    } as unknown as SecurityFindingService,
    notifications: {
      deliver: vi.fn(),
      get: vi.fn(),
      ...overrides.notifications,
    } as unknown as SecurityNotificationService,
    secrets: {
      get: vi.fn(),
    } as unknown as SecretStore,
    alerts: {
      evaluateEnabledRules: vi.fn(),
      ...overrides.alerts,
    } as unknown as AlertService,
    dependencies: {
      checkAll: vi.fn(),
      ...overrides.dependencies,
    } as unknown as DependencyService,
    alertNotifications: {
      deliver: vi.fn(),
      ...overrides.alertNotifications,
    } as unknown as NotificationService,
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

  it("keeps polling while a cancellation is awaiting provider confirmation", async () => {
    const support = stubSupport({
      executions: {
        sync: vi.fn().mockResolvedValue({ status: "CANCELLING" }),
      } as unknown as Partial<ExecutionService>,
    });
    await ciEventsProcessor(support, jobOf({ tenantId: "t1", executionId: "e1", pollCount: 5 }));
    expect(support.enqueue).toHaveBeenCalledWith({
      queue: "ci-events",
      data: { tenantId: "t1", executionId: "e1", pollCount: 6 },
      delayMs: CI_POLL_DELAY_MS,
    });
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
        sourceEventId: "webhook-1",
      },
      expect.objectContaining({ id: "system" }),
    );
    expect(markStatus).toHaveBeenNthCalledWith(2, "webhook-1", "PROCESSED");
  });

  it("refuses jobs whose tenant/integration does not match the persisted event", async () => {
    const findById = vi.fn().mockResolvedValue(webhookEvent);
    const markStatus = vi.fn();
    const recordError = vi.fn();
    const support = stubSupport({
      webhookEvents: { findById, markStatus, recordError },
    });

    await scmProcessingProcessor(
      support,
      jobOf({ webhookEventId: "webhook-1", tenantId: "other-tenant", integrationId: "integration-1" }),
    );

    expect(markStatus).toHaveBeenCalledWith("webhook-1", "FAILED");
    expect(recordError).toHaveBeenCalledWith(
      "webhook-1",
      expect.stringContaining("mismatch"),
    );
    expect(support.executions.triggerFromWebhook).not.toHaveBeenCalled();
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
        jobOf({ webhookEventId: "webhook-1", tenantId: "tenant-1", integrationId: "integration-1" }),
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
        jobOf({ webhookEventId: "webhook-1", tenantId: "tenant-1", integrationId: "integration-1" }),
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

describe("monitoringCorrelationProcessor", () => {
  it("evaluates every enabled alert rule for the tenant", async () => {
    const evaluateEnabledRules = vi
      .fn()
      .mockResolvedValue([{ ruleId: "r1", firing: true, value: 3, samples: 2 }]);
    const support = stubSupport({
      alerts: { evaluateEnabledRules } as unknown as Partial<AlertService>,
    });

    await monitoringCorrelationProcessor(support, jobOf({ tenantId: "t1" }));
    expect(evaluateEnabledRules).toHaveBeenCalledWith("t1");
  });

  it("swallows rule-evaluation errors (data issues, not transient)", async () => {
    const support = stubSupport({
      alerts: {
        evaluateEnabledRules: vi.fn().mockRejectedValue(new Error("bad rule query")),
      } as unknown as Partial<AlertService>,
    });
    await expect(
      monitoringCorrelationProcessor(support, jobOf({ tenantId: "t1" })),
    ).resolves.toBeUndefined();
  });

  it("rejects jobs missing the tenant payload", async () => {
    const support = stubSupport({});
    await expect(monitoringCorrelationProcessor(support, jobOf({}))).rejects.toThrow(/tenantId/);
  });
});

describe("dependencyCheckProcessor", () => {
  it("runs the dependency sweep for the tenant", async () => {
    const checkAll = vi.fn().mockResolvedValue({
      checked: 2,
      outcomes: [],
      summary: { UP: 2, DEGRADED: 0, DOWN: 0, UNKNOWN: 0 },
    });
    const support = stubSupport({
      dependencies: { checkAll } as unknown as Partial<DependencyService>,
    });

    await dependencyCheckProcessor(support, jobOf({ tenantId: "t1" }));
    expect(checkAll).toHaveBeenCalledWith("t1");
  });

  it("swallows sweep failures so the worker keeps running", async () => {
    const support = stubSupport({
      dependencies: {
        checkAll: vi.fn().mockRejectedValue(new Error("mongo down")),
      } as unknown as Partial<DependencyService>,
    });
    await expect(
      dependencyCheckProcessor(support, jobOf({ tenantId: "t1" })),
    ).resolves.toBeUndefined();
  });

  it("rejects jobs missing the tenant payload", async () => {
    const support = stubSupport({});
    await expect(dependencyCheckProcessor(support, jobOf({}))).rejects.toThrow(/tenantId/);
  });
});

describe("notificationDeliveryProcessor (dispatcher)", () => {
  it("delivers one alert notification attempt (Phase 6 deliveryId)", async () => {
    const deliver = vi.fn().mockResolvedValue({ id: "d1", status: "SENT" });
    const support = stubSupport({
      alertNotifications: { deliver } as unknown as Partial<NotificationService>,
    });

    await notificationDeliveryProcessor(support, jobOf({ tenantId: "t1", deliveryId: "d1" }));
    expect(deliver).toHaveBeenCalledWith("t1", "d1");
  });

  it("verifies tenant ownership, then drives one bounded outbox attempt (Phase 3 notificationId)", async () => {
    const deliver = vi.fn().mockResolvedValue(undefined);
    const get = vi.fn().mockResolvedValue({
      id: "n1",
      tenantId: "tenant-1",
      status: "PENDING",
    });
    const support = stubSupport({
      notifications: { deliver, get } as unknown as Partial<SecurityNotificationService>,
    });

    await notificationDeliveryProcessor(
      support,
      jobOf({ notificationId: "n1", tenantId: "tenant-1" }),
    );

    expect(get).toHaveBeenCalledWith("tenant-1", "n1");
    expect(deliver).toHaveBeenCalledWith("n1");
  });

  it("refuses outbox entries that are not visible to the job tenant", async () => {
    const deliver = vi.fn();
    const get = vi.fn().mockResolvedValue(null);
    const support = stubSupport({
      notifications: { deliver, get } as unknown as Partial<SecurityNotificationService>,
    });

    await notificationDeliveryProcessor(
      support,
      jobOf({ notificationId: "n1", tenantId: "other-tenant" }),
    );

    expect(deliver).not.toHaveBeenCalled();
  });

  it("rejects jobs missing the tenant-scoped payload", async () => {
    const support = stubSupport({});
    await expect(
      notificationDeliveryProcessor(support, jobOf({ tenantId: "t1" })),
    ).rejects.toThrow(/notificationId|deliveryId/);
    await expect(
      notificationDeliveryProcessor(support, jobOf({ notificationId: "n1" })),
    ).rejects.toThrow(/notificationId\/tenantId/);
  });
});

describe("processedQueueNames", () => {
  it("lists exactly the Phase 2 + Phase 3 + Phase 6 wired queues", () => {
    expect(processedQueueNames().sort()).toEqual([
      "ci-events",
      "dependency-checks",
      "monitoring-correlation",
      "notification-delivery",
      "scan-ingestion",
      "scm-processing",
      "security-scans",
    ]);
  });
});
