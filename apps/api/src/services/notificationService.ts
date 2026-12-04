import {
  AlertSeverity,
  NotificationChannel,
  NotificationDeliveryDTO,
} from "@premortem/shared";
import type { HttpClient } from "@premortem/connectors";
import { requireFound } from "../errors";
import { Db, NotificationDeliveryRecord } from "../repos";

/**
 * Phase 6 Module 6 — notification routing and delivery. A delivery record is
 * created per (alert, channel); the worker drives attempts with bounded
 * retries and exponential backoff, and every attempt is reflected in
 * `attempts` / `status` / `lastError` so retry history is fully auditable.
 *
 * Deliveries are honest: transports that are not configured in this
 * deployment FAIL with a clear `lastError` instead of pretending to succeed.
 * PLATFORM is always available — the delivery record itself is the in-platform
 * notification surface.
 */
export interface NotificationPayload {
  alertId: string;
  summary: string;
  severity: AlertSeverity;
  ruleName?: string;
}

export interface NotificationTransport {
  /** Deliver one notification; throwing fails the attempt (retried later). */
  deliver(channel: NotificationChannel, payload: NotificationPayload): Promise<void>;
}

export const DEFAULT_MAX_ATTEMPTS = 3;
export const DEFAULT_RETRY_BASE_MS = 30_000;

/**
 * Default transport. PLATFORM resolves immediately; WEBHOOK posts the payload
 * to a deployment-configured URL through an SSRF-guarded client when one is
 * provided; EMAIL requires a transport this deployment does not ship.
 */
export function createDefaultTransport(opts: {
  webhookUrl?: string;
  http?: HttpClient;
} = {}): NotificationTransport {
  return {
    async deliver(channel, payload) {
      if (channel === "PLATFORM") return;
      if (channel === "WEBHOOK") {
        if (!opts.webhookUrl) {
          throw new Error(
            "WEBHOOK transport is not configured (set NOTIFICATION_WEBHOOK_URL)",
          );
        }
        if (!opts.http) {
          throw new Error("WEBHOOK transport has no SSRF-guarded HTTP client");
        }
        const res = await opts.http.request(opts.webhookUrl, {
          method: "POST",
          body: payload,
        });
        if (res.status < 200 || res.status >= 300) {
          throw new Error(`Webhook responded with status ${res.status}`);
        }
        return;
      }
      throw new Error("EMAIL transport is not configured in this deployment");
    },
  };
}

export class NotificationService {
  constructor(
    private readonly db: Db,
    private readonly transport: NotificationTransport = createDefaultTransport(),
    private readonly maxAttempts: number = DEFAULT_MAX_ATTEMPTS,
    private readonly retryBaseMs: number = DEFAULT_RETRY_BASE_MS,
  ) {}

  /** Creates PENDING delivery records for every configured channel. */
  async route(
    tenantId: string,
    alertId: string,
    channels: NotificationChannel[],
  ): Promise<NotificationDeliveryRecord[]> {
    const deliveries: NotificationDeliveryRecord[] = [];
    for (const channel of channels) {
      deliveries.push(
        await this.db.notificationDeliveries.create({
          tenantId,
          alertId,
          channel,
          status: "PENDING",
          attempts: 0,
        }),
      );
    }
    return deliveries;
  }

  /**
   * One delivery attempt (worker-driven). Idempotent for terminal states.
   * Skipped deliveries (alert resolved/suppressed meanwhile) are recorded as
   * FAILED with an explanatory error so the routing decision is auditable.
   */
  async deliver(
    tenantId: string,
    deliveryId: string,
  ): Promise<NotificationDeliveryDTO> {
    const delivery = requireFound(
      await this.db.notificationDeliveries.findByTenantAndId(tenantId, deliveryId),
      "Delivery not found",
    );
    if (delivery.status === "SENT" || delivery.status === "FAILED") {
      return toDeliveryDto(delivery); // terminal — no re-delivery
    }

    const alert = await this.db.alerts.findByTenantAndId(tenantId, delivery.alertId);
    if (!alert || (alert.status !== "FIRING" && alert.status !== "ACKNOWLEDGED")) {
      await this.db.notificationDeliveries.update(delivery.id, {
        status: "FAILED",
        lastError: "Alert no longer active — delivery skipped",
      });
      const fresh = requireFound(
        await this.db.notificationDeliveries.findByTenantAndId(tenantId, deliveryId),
      );
      return toDeliveryDto(fresh);
    }

    try {
      await this.transport.deliver(delivery.channel, {
        alertId: alert.id,
        summary: alert.summary,
        severity: alert.severity,
      });
      await this.db.notificationDeliveries.update(delivery.id, {
        status: "SENT",
        attempts: delivery.attempts + 1,
        lastError: undefined,
        nextAttemptAt: undefined,
        deliveredAt: new Date(),
      });
    } catch (err) {
      const attempts = delivery.attempts + 1;
      const lastError = err instanceof Error ? err.message : String(err);
      if (attempts >= this.maxAttempts) {
        await this.db.notificationDeliveries.update(delivery.id, {
          status: "FAILED",
          attempts,
          lastError,
          nextAttemptAt: undefined,
        });
      } else {
        await this.db.notificationDeliveries.update(delivery.id, {
          status: "RETRYING",
          attempts,
          lastError,
          nextAttemptAt: new Date(Date.now() + this.retryBaseMs * 2 ** (attempts - 1)),
        });
      }
    }

    const fresh = requireFound(
      await this.db.notificationDeliveries.findByTenantAndId(tenantId, deliveryId),
    );
    return toDeliveryDto(fresh);
  }

  /** Delivery history for one alert (tenant-scoped existence check). */
  async listByAlert(
    tenantId: string,
    alertId: string,
  ): Promise<NotificationDeliveryDTO[]> {
    requireFound(
      await this.db.alerts.findByTenantAndId(tenantId, alertId),
      "Alert not found",
    );
    const deliveries = await this.db.notificationDeliveries.listByAlert(alertId);
    return deliveries.map(toDeliveryDto);
  }
}

export function toDeliveryDto(record: NotificationDeliveryRecord): NotificationDeliveryDTO {
  return {
    id: record.id,
    alertId: record.alertId,
    channel: record.channel,
    status: record.status,
    attempts: record.attempts,
    lastError: record.lastError,
    nextAttemptAt: record.nextAttemptAt?.toISOString(),
    deliveredAt: record.deliveredAt?.toISOString(),
    createdAt: record.createdAt.toISOString(),
  };
}
