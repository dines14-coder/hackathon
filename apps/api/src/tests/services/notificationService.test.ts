import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  NotificationService,
  NotificationTransport,
} from "../../services/notificationService";
import { Db } from "../../repos";
import { createFakeDb } from "../helpers/fakeDb";

/**
 * Phase 6 Module 6 — notification routing and delivery. Attempts are bounded
 * with exponential backoff; terminal states are idempotent; deliveries for
 * alerts that resolved meanwhile fail with an auditable reason.
 */
const TENANT = "tenant-1";

describe("NotificationService", () => {
  let db: Db;
  let service: NotificationService;
  let transport: NotificationTransport;

  const seedAlert = async (status: "FIRING" | "RESOLVED" = "FIRING") =>
    (
      await db.alerts.upsertByDedupKey({
        tenantId: TENANT,
        ruleId: "rule-1",
        severity: "WARNING",
        status,
        dedupKey: "rule-1|*|*|0",
        summary: "High error rate",
        evaluationCount: 1,
        firstFiredAt: new Date(),
        lastFiredAt: new Date(),
      })
    ).record;

  beforeEach(() => {
    db = createFakeDb();
    transport = { deliver: vi.fn(async () => {}) };
    service = new NotificationService(db, transport);
  });

  it("routes one PENDING delivery per channel", async () => {
    const alert = await seedAlert();
    const deliveries = await service.route(TENANT, alert.id, ["PLATFORM", "WEBHOOK"]);
    expect(deliveries).toHaveLength(2);
    expect(deliveries.every((d) => d.status === "PENDING" && d.attempts === 0)).toBe(true);
  });

  it("delivers successfully and is idempotent for terminal states", async () => {
    const alert = await seedAlert();
    const [delivery] = await service.route(TENANT, alert.id, ["PLATFORM"]);
    const first = await service.deliver(TENANT, delivery.id);
    expect(first.status).toBe("SENT");
    expect(first.attempts).toBe(1);
    expect(first.deliveredAt).toBeTruthy();

    const second = await service.deliver(TENANT, delivery.id);
    expect(second.status).toBe("SENT");
    expect(second.attempts).toBe(1);
    expect(transport.deliver).toHaveBeenCalledTimes(1);
  });

  it("retries with exponential backoff and gives up at max attempts", async () => {
    const failing: NotificationTransport = {
      deliver: vi.fn(async () => {
        throw new Error("network down");
      }),
    };
    const bounded = new NotificationService(db, failing, 3, 60_000);
    const alert = await seedAlert();
    const [delivery] = await bounded.route(TENANT, alert.id, ["WEBHOOK"]);

    const first = await bounded.deliver(TENANT, delivery.id);
    expect(first.status).toBe("RETRYING");
    expect(first.attempts).toBe(1);
    expect(first.lastError).toBe("network down");
    const firstNext = first.nextAttemptAt;
    expect(firstNext).toBeTruthy();

    const second = await bounded.deliver(TENANT, delivery.id);
    expect(second.status).toBe("RETRYING");
    expect(second.attempts).toBe(2);
    expect(second.nextAttemptAt! > firstNext!).toBe(true); // backoff doubled

    const third = await bounded.deliver(TENANT, delivery.id);
    expect(third.status).toBe("FAILED");
    expect(third.attempts).toBe(3);
    expect(third.nextAttemptAt).toBeUndefined();

    const fourth = await bounded.deliver(TENANT, delivery.id);
    expect(fourth.status).toBe("FAILED");
    expect(failing.deliver).toHaveBeenCalledTimes(3);
  });

  it("fails deliveries whose alert is no longer active", async () => {
    const alert = await seedAlert();
    const [delivery] = await service.route(TENANT, alert.id, ["PLATFORM"]);
    await db.alerts.update(alert.id, { status: "RESOLVED", resolvedAt: new Date() });
    const result = await service.deliver(TENANT, delivery.id);
    expect(result.status).toBe("FAILED");
    expect(result.lastError).toContain("no longer active");
    expect(transport.deliver).not.toHaveBeenCalled();
  });

  it("lists delivery history only for the owning tenant's alert", async () => {
    const alert = await seedAlert();
    await service.route(TENANT, alert.id, ["PLATFORM"]);
    const history = await service.listByAlert(TENANT, alert.id);
    expect(history).toHaveLength(1);
    await expect(service.listByAlert("tenant-2", alert.id)).rejects.toThrow(/Alert not found/);
  });
});
