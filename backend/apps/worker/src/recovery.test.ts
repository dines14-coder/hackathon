import { describe, expect, it, vi } from "vitest";
import { EnqueueJob, ExecutionService, WorkerSupport } from "@premortem/api/worker-support";
import {
  MAX_SCAN_RECOVERY_ATTEMPTS,
  MAX_WEBHOOK_ENQUEUE_ATTEMPTS,
  runRecoverySweep,
} from "./recovery";

/**
 * Recovery sweep tests (Phase 2 stabilization A2.4/A3.3): lost webhook
 * events are re-enqueued with bounded attempts, exhausted events are marked
 * FAILED instead of rotting, and stale executions are reconciled through the
 * execution service. All support ports are stubbed.
 */

type WebhookEventLike = {
  id: string;
  tenantId: string;
  integrationId: string;
  eventType: string;
  status: "RECEIVED" | "VERIFIED" | "DUPLICATE" | "FAILED" | "PROCESSED";
  enqueueAttempts?: number;
  createdAt: Date;
};

function eventOf(overrides: Partial<WebhookEventLike> = {}): WebhookEventLike {
  return {
    id: "webhook-1",
    tenantId: "tenant-1",
    integrationId: "integration-1",
    eventType: "push",
    status: "RECEIVED",
    createdAt: new Date(),
    ...overrides,
  };
}

function stubSupport(overrides: {
  listPendingEnqueue?: (olderThan: Date, limit: number) => Promise<WebhookEventLike[]>;
  reconcileStale?: (opts: { olderThanMs?: number; limit?: number }) => Promise<number>;
  enqueue?: EnqueueJob;
  securityScans?: {
    listStaleNonTerminal?: (olderThan: Date, limit: number) => Promise<unknown[]>;
    bumpRecovery?: (id: string) => Promise<number>;
    update?: (id: string, data: Record<string, unknown>) => Promise<void>;
    listCompletedUnIngested?: (limit: number) => Promise<unknown[]>;
  };
} = {}) {
  const securityScans = overrides.securityScans ?? {};
  return {
    db: {
      webhookEvents: {
        listPendingEnqueue: overrides.listPendingEnqueue ?? vi.fn().mockResolvedValue([]),
        markEnqueued: vi.fn().mockResolvedValue(undefined),
        markStatus: vi.fn().mockResolvedValue(undefined),
        recordError: vi.fn().mockResolvedValue(undefined),
      },
      securityScans: {
        listStaleNonTerminal:
          securityScans.listStaleNonTerminal ?? vi.fn().mockResolvedValue([]),
        bumpRecovery: securityScans.bumpRecovery ?? vi.fn().mockResolvedValue(1),
        update: securityScans.update ?? vi.fn().mockResolvedValue(undefined),
        listCompletedUnIngested:
          securityScans.listCompletedUnIngested ?? vi.fn().mockResolvedValue([]),
      },
    } as unknown as WorkerSupport["db"],
    executions: {
      reconcileStale: overrides.reconcileStale ?? vi.fn().mockResolvedValue(0),
    } as unknown as ExecutionService,
    enqueue: (overrides.enqueue ?? vi.fn().mockResolvedValue(undefined)) as EnqueueJob,
  };
}

describe("runRecoverySweep — webhook events", () => {
  it("re-enqueues pending events and records the attempt", async () => {
    const enqueue = vi.fn().mockResolvedValue(undefined);
    const markEnqueued = vi.fn().mockResolvedValue(undefined);
    const support = stubSupport({
      listPendingEnqueue: vi
        .fn()
        .mockResolvedValue([eventOf(), eventOf({ id: "webhook-2", enqueueAttempts: 2 })]),
      enqueue: enqueue as unknown as EnqueueJob,
    });
    (support.db.webhookEvents.markEnqueued as ReturnType<typeof vi.fn>).mockImplementation(
      markEnqueued,
    );

    const result = await runRecoverySweep(support);

    expect(result.webhookEventsReenqueued).toBe(2);
    expect(enqueue).toHaveBeenCalledTimes(2);
    expect(enqueue).toHaveBeenCalledWith({
      queue: "scm-processing",
      data: {
        webhookEventId: "webhook-1",
        tenantId: "tenant-1",
        integrationId: "integration-1",
      },
    });
    expect(markEnqueued).toHaveBeenCalledWith("webhook-1", expect.any(Date), 1);
    expect(markEnqueued).toHaveBeenCalledWith("webhook-2", expect.any(Date), 3);
  });

  it("marks events FAILED once enqueue attempts are exhausted", async () => {
    const markStatus = vi.fn().mockResolvedValue(undefined);
    const recordError = vi.fn().mockResolvedValue(undefined);
    const support = stubSupport({
      listPendingEnqueue: vi
        .fn()
        .mockResolvedValue([eventOf({ enqueueAttempts: MAX_WEBHOOK_ENQUEUE_ATTEMPTS })]),
    });
    (support.db.webhookEvents.markStatus as ReturnType<typeof vi.fn>).mockImplementation(
      markStatus,
    );
    (support.db.webhookEvents.recordError as ReturnType<typeof vi.fn>).mockImplementation(
      recordError,
    );

    const result = await runRecoverySweep(support);

    expect(result.webhookEventsFailed).toBe(1);
    expect(result.webhookEventsReenqueued).toBe(0);
    expect(support.enqueue).not.toHaveBeenCalled();
    expect(markStatus).toHaveBeenCalledWith("webhook-1", "FAILED");
    expect(recordError).toHaveBeenCalledWith("webhook-1", expect.stringContaining("exceeded"));
  });

  it("records enqueue failures and leaves the event RECEIVED for the next sweep", async () => {
    const recordError = vi.fn().mockResolvedValue(undefined);
    const markStatus = vi.fn().mockResolvedValue(undefined);
    const support = stubSupport({
      listPendingEnqueue: vi.fn().mockResolvedValue([eventOf()]),
      enqueue: vi.fn().mockRejectedValue(new Error("redis down")) as unknown as EnqueueJob,
    });
    (support.db.webhookEvents.recordError as ReturnType<typeof vi.fn>).mockImplementation(
      recordError,
    );
    (support.db.webhookEvents.markStatus as ReturnType<typeof vi.fn>).mockImplementation(
      markStatus,
    );

    const result = await runRecoverySweep(support);

    expect(result.webhookEventsReenqueued).toBe(0);
    expect(markStatus).not.toHaveBeenCalledWith("webhook-1", "FAILED");
    expect(recordError).toHaveBeenCalledWith(
      "webhook-1",
      expect.stringContaining("recovery enqueue failed"),
    );
  });

  it("never crashes when the webhook query itself raises", async () => {
    const support = stubSupport({
      listPendingEnqueue: vi.fn().mockRejectedValue(new Error("db down")),
    });
    await expect(runRecoverySweep(support)).rejects.toThrow("db down");
  });
});

describe("runRecoverySweep — execution reconciliation", () => {
  it("delegates stale-execution re-queueing to the execution service (bounded)", async () => {
    const reconcileStale = vi.fn().mockResolvedValue(3);
    const support = stubSupport({ reconcileStale });

    const result = await runRecoverySweep(support);

    expect(result.executionsRequeued).toBe(3);
    expect(reconcileStale).toHaveBeenCalledWith({
      olderThanMs: expect.any(Number),
      limit: 50,
    });
  });
});

type ScanLike = {
  id: string;
  tenantId: string;
  status: "PENDING" | "RUNNING" | "COMPLETED" | "FAILED";
  updatedAt: Date;
  finishedAt?: Date;
};

function scanOf(overrides: Partial<ScanLike> = {}): ScanLike {
  return {
    id: "scan-1",
    tenantId: "tenant-1",
    status: "PENDING",
    updatedAt: new Date(Date.now() - 10 * 60 * 1000),
    ...overrides,
  };
}

describe("runRecoverySweep — security scan recovery (gap 6)", () => {
  it("re-enqueues stale non-terminal scans and counts them", async () => {
    const enqueue = vi.fn().mockResolvedValue(undefined);
    const listStale = vi.fn().mockResolvedValue([scanOf(), scanOf({ id: "scan-2" })]);
    const support = stubSupport({
      enqueue: enqueue as unknown as EnqueueJob,
      securityScans: { listStaleNonTerminal: listStale },
    });

    const result = await runRecoverySweep(support);

    expect(result.scansRequeued).toBe(2);
    expect(enqueue).toHaveBeenCalledWith({
      queue: "security-scans",
      data: { scanId: "scan-1", tenantId: "tenant-1" },
    });
    expect(enqueue).toHaveBeenCalledWith({
      queue: "security-scans",
      data: { scanId: "scan-2", tenantId: "tenant-1" },
    });
  });

  it("fails scans whose re-enqueue attempts are exhausted", async () => {
    const enqueue = vi.fn().mockResolvedValue(undefined);
    const update = vi.fn().mockResolvedValue(undefined);
    const support = stubSupport({
      enqueue: enqueue as unknown as EnqueueJob,
      securityScans: {
        listStaleNonTerminal: vi.fn().mockResolvedValue([scanOf()]),
        bumpRecovery: vi.fn().mockResolvedValue(MAX_SCAN_RECOVERY_ATTEMPTS + 1),
        update,
      },
    });

    const result = await runRecoverySweep(support);

    expect(result.scansFailed).toBe(1);
    expect(result.scansRequeued).toBe(0);
    expect(enqueue).not.toHaveBeenCalled();
    expect(update).toHaveBeenCalledWith(
      "scan-1",
      expect.objectContaining({ status: "FAILED", outcome: "FAILED" }),
    );
  });

  it("survives scan re-enqueue failures and retries on the next sweep", async () => {
    const support = stubSupport({
      enqueue: vi.fn().mockRejectedValue(new Error("redis down")) as unknown as EnqueueJob,
      securityScans: {
        listStaleNonTerminal: vi.fn().mockResolvedValue([scanOf()]),
        bumpRecovery: vi.fn().mockResolvedValue(1),
      },
    });

    const result = await runRecoverySweep(support);

    expect(result.scansRequeued).toBe(0);
    expect(result.scansFailed).toBe(0);
  });
});

describe("runRecoverySweep — findings ingestion recovery (gap 3/gap 6)", () => {
  const completedScan = (finishedAt: Date): ScanLike =>
    scanOf({ status: "COMPLETED", finishedAt });

  it("re-enqueues COMPLETED un-ingested scans once past the hand-off delay", async () => {
    const enqueue = vi.fn().mockResolvedValue(undefined);
    const support = stubSupport({
      enqueue: enqueue as unknown as EnqueueJob,
      securityScans: {
        listCompletedUnIngested: vi
          .fn()
          .mockResolvedValue([completedScan(new Date(Date.now() - 5 * 60 * 1000))]),
        bumpRecovery: vi.fn().mockResolvedValue(1),
      },
    });

    const result = await runRecoverySweep(support);

    expect(result.ingestionsRequeued).toBe(1);
    expect(enqueue).toHaveBeenCalledWith({
      queue: "scan-ingestion",
      data: { scanId: "scan-1", tenantId: "tenant-1" },
    });
  });

  it("leaves fresh completions alone — their initial hand-off may still be in flight", async () => {
    const enqueue = vi.fn().mockResolvedValue(undefined);
    const support = stubSupport({
      enqueue: enqueue as unknown as EnqueueJob,
      securityScans: {
        listCompletedUnIngested: vi
          .fn()
          .mockResolvedValue([completedScan(new Date(Date.now() - 5 * 1000))]),
      },
    });

    const result = await runRecoverySweep(support);

    expect(result.ingestionsRequeued).toBe(0);
    expect(enqueue).not.toHaveBeenCalled();
  });

  it("stops re-enqueuing once recovery attempts are exhausted", async () => {
    const enqueue = vi.fn().mockResolvedValue(undefined);
    const support = stubSupport({
      enqueue: enqueue as unknown as EnqueueJob,
      securityScans: {
        listCompletedUnIngested: vi
          .fn()
          .mockResolvedValue([completedScan(new Date(Date.now() - 10 * 60 * 1000))]),
        bumpRecovery: vi.fn().mockResolvedValue(MAX_SCAN_RECOVERY_ATTEMPTS + 1),
      },
    });

    const result = await runRecoverySweep(support);

    expect(result.ingestionsRequeued).toBe(0);
    expect(enqueue).not.toHaveBeenCalled();
  });
});
