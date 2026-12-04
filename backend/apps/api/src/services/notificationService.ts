import {
  AlertSeverity,
  NotificationChannel,
  NotificationDeliveryDTO,
  NOTIFICATION_EVENT_TYPES,
  NotificationEventType,
  SecurityNotificationDTO,
  SecurityNotificationQueryInput,
} from "@premortem/shared";
import type { HttpClient } from "@premortem/connectors";
import { requireFound } from "../errors";
import { getLogger } from "../logger";
import { EnqueueJob } from "../queue";
import {
  Db,
  ListOptions,
  NotificationDeliveryRecord,
  SecurityFindingRecord,
  SecurityNotificationRecord,
} from "../repos";
import { AuditService } from "./auditService";

// ---------------------------------------------------------------------------
// Phase 6 Module 6 — alert notification routing and delivery
// ---------------------------------------------------------------------------

/**
 * A delivery record is created per (alert, channel); the worker drives
 * attempts with bounded retries and exponential backoff, and every attempt
 * is reflected in `attempts` / `status` / `lastError` so retry history is
 * fully auditable.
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

// ---------------------------------------------------------------------------
// Phase 3 (B7) — Security notifications: durable outbox with email provider
// ---------------------------------------------------------------------------

/**
 * Security notifications (B7): a durable outbox with a real email provider.
 *
 * - Events are recorded to the outbox FIRST (status PENDING) and only move
 *   to SENT after the configured provider accepts the email — an outbox
 *   entry is never presented as successfully delivered (spec B7).
 * - Every delivery attempt, error and timestamp is persisted per attempt.
 *   Retries are bounded by MAX_DELIVERY_ATTEMPTS, then the entry terminates
 *   as FAILED with the last error instead of retrying forever.
 * - Outbox idempotency: (tenantId, dedupKey) is unique, so re-recording the
 *   same event never duplicates an email.
 * - Bodies are composed from rule ids, severities and locations only —
 *   secret contents never appear in a notification.
 *
 * The provider is an HTTP-webhook style email service configured through
 * env vars (NOTIFICATION_PROVIDER_URL / NOTIFICATION_PROVIDER_TOKEN). When
 * no provider is configured, events are still recorded and the delivery
 * attempt terminates FAILED with a clear "no provider configured" error —
 * they are never faked as delivered.
 */

/** How many delivery attempts an entry gets before it is marked FAILED. */
export const MAX_DELIVERY_ATTEMPTS = 3;

/** Delay between delivery retries (worker re-enqueue). */
export const DELIVERY_RETRY_DELAY_MS = 30_000;

/** Recipient roles for security events (tenant-level). */
const RECIPIENT_ROLES: readonly string[] = [
  "SUPER_ADMIN",
  "ORG_ADMIN",
  "SECURITY_ENGINEER",
];

/** Hard cap on resolved recipients per event (B9). */
const MAX_RECIPIENTS = 20;

/** Open findings older than this count as overdue remediation (B7 sweep). */
export const REMEDIATION_OVERDUE_DAYS = 30;

const SYSTEM_ACTOR = { actorId: "system", actorEmail: "system@premortem.local" };

/** Contract for a real email delivery provider. MUST throw on failure. */
export interface EmailDeliveryProvider {
  deliver(input: {
    to: string;
    from: string;
    subject: string;
    text: string;
  }): Promise<void>;
}

/**
 * Typed delivery failure (gap 10). `retryable` distinguishes transient
 * provider outages (transport errors, 408/429/5xx — worth the bounded
 * retries) from permanent rejections (other 4xx — retrying cannot help, the
 * entry fails immediately and visibly instead of burning attempts).
 */
export class EmailDeliveryError extends Error {
  constructor(
    message: string,
    readonly retryable: boolean,
  ) {
    super(message);
    this.name = "EmailDeliveryError";
  }
}

/**
 * HTTP-webhook email provider. The endpoint URL and bearer token come from
 * operator-controlled environment configuration; non-2xx responses and
 * transport errors surface as typed delivery failures.
 */
export class HttpEmailProvider implements EmailDeliveryProvider {
  constructor(
    private readonly http: HttpClient,
    private readonly endpointUrl: string,
    private readonly token?: string,
  ) {}

  async deliver(input: {
    to: string;
    from: string;
    subject: string;
    text: string;
  }): Promise<void> {
    let res;
    try {
      res = await this.http.request(this.endpointUrl, {
        method: "POST",
        headers: {
          ...(this.token ? { authorization: `Bearer ${this.token}` } : {}),
        },
        body: {
          to: input.to,
          from: input.from,
          subject: input.subject,
          text: input.text,
        },
        timeoutMs: 15_000,
      });
    } catch (err) {
      throw new EmailDeliveryError(
        `email provider transport error: ${err instanceof Error ? err.message : String(err)}`,
        true,
      );
    }
    if (res.status < 200 || res.status >= 300) {
      const retryable = res.status === 408 || res.status === 429 || res.status >= 500;
      throw new EmailDeliveryError(
        `email provider responded with status ${res.status}`,
        retryable,
      );
    }
  }
}

/** One event to record in the outbox — composed by the event hooks. */
export interface SecurityNotificationEvent {
  type: NotificationEventType;
  /** Deterministic dedup key (per event source), e.g. `gate-blocked:<id>`. */
  key: string;
  subject: string;
  /** Redacted body — never contains secret contents. */
  body: string;
  metadata: Record<string, string | number | boolean | undefined>;
}

export class SecurityNotificationService {
  constructor(
    private readonly db: Db,
    private readonly audit: AuditService,
    private readonly provider?: EmailDeliveryProvider,
    private readonly enqueue?: EnqueueJob,
    private readonly fromEmail = "security@premortem.local",
  ) {}

  /**
   * Records one event in the outbox for every tenant security recipient and
   * hands each created entry to the delivery queue. Idempotent per
   * (tenant, dedupKey) — re-recording the same event never duplicates
   * emails. Enqueue failures are swallowed: the entry stays PENDING and the
   * delivery sweep re-enqueues it.
   */
  async notify(
    tenantId: string,
    event: SecurityNotificationEvent,
  ): Promise<{ created: number }> {
    if (!NOTIFICATION_EVENT_TYPES.includes(event.type)) {
      throw new Error(`Unknown notification event type: ${event.type}`);
    }
    const recipients = await this.resolveRecipients(tenantId);
    let created = 0;
    for (const recipient of recipients) {
      const dedupKey = `${event.key}:${recipient}`;
      const { record, created: isNew } = await this.db.securityNotifications.create({
        tenantId,
        eventType: event.type,
        dedupKey,
        subject: event.subject.slice(0, 200),
        body: event.body.slice(0, 5_000),
        recipientEmail: recipient,
      });
      if (!isNew) continue;
      created += 1;
      await this.audit.record(tenantId, SYSTEM_ACTOR, {
        action: "security.notification.created",
        resourceType: "security_notification",
        resourceId: record.id,
        outcome: "INFO",
        metadata: {
          eventType: event.type,
          recipient,
          ...event.metadata,
        },
      });
      if (this.enqueue) {
        try {
          await this.enqueue({
            queue: "notification-delivery",
            data: { notificationId: record.id, tenantId },
          });
        } catch (err) {
          // Outbox-first: the PENDING record is durable; the delivery sweep
          // (listPendingDelivery) re-enqueues it on its next pass.
          getLogger().warn(
            { notificationId: record.id, err: (err as Error).message },
            "notification enqueue failed (delivery sweep will retry)",
          );
        }
      }
    }
    return { created };
  }

  /**
   * Worker hook: performs ONE bounded delivery attempt for an outbox entry.
   * Idempotent — terminal entries are no-ops. Retryable failures re-enqueue
   * with a delay until MAX_DELIVERY_ATTEMPTS, then the entry is marked
   * FAILED (the email was never delivered and is never claimed to be).
   */
  async deliver(notificationId: string): Promise<void> {
    const record = await this.db.securityNotifications.findById(notificationId);
    if (!record) {
      getLogger().warn({ notificationId }, "notification delivery: entry not found");
      return;
    }
    if (record.status !== "PENDING") {
      return; // idempotent re-delivery — already terminal
    }

    // Atomic claim: attempts++ while still PENDING. A concurrent processor
    // that already flipped the status makes the claim return null.
    const claimed = await this.db.securityNotifications.recordAttempt(notificationId);
    if (!claimed) return;

    if (!this.provider) {
      // Honest terminal failure: without a provider the email was NOT sent.
      const failed = await this.db.securityNotifications.markFailed(
        notificationId,
        "no email delivery provider configured",
      );
      if (failed) {
        await this.audit.record(record.tenantId, SYSTEM_ACTOR, {
          action: "security.notification.failed",
          resourceType: "security_notification",
          resourceId: notificationId,
          outcome: "FAILURE",
          metadata: { eventType: record.eventType, reason: "no provider configured" },
        });
      }
      return;
    }

    try {
      await this.provider.deliver({
        to: record.recipientEmail,
        from: this.fromEmail,
        subject: record.subject,
        text: record.body,
      });
      const sent = await this.db.securityNotifications.markSent(notificationId);
      if (sent) {
        await this.audit.record(record.tenantId, SYSTEM_ACTOR, {
          action: "security.notification.sent",
          resourceType: "security_notification",
          resourceId: notificationId,
          outcome: "SUCCESS",
          metadata: {
            eventType: record.eventType,
            recipient: record.recipientEmail,
            attempts: claimed.attempts,
          },
        });
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      // Non-retryable provider rejections (permanent 4xx) terminate the
      // entry immediately — retrying cannot help (gap 10). Unknown errors
      // stay retryable so transient faults keep the bounded retry path.
      const retryable = !(err instanceof EmailDeliveryError) || err.retryable;
      if (!retryable || claimed.attempts >= MAX_DELIVERY_ATTEMPTS) {
        const failed = await this.db.securityNotifications.markFailed(notificationId, message);
        if (failed) {
          await this.audit.record(record.tenantId, SYSTEM_ACTOR, {
            action: "security.notification.failed",
            resourceType: "security_notification",
            resourceId: notificationId,
            outcome: "FAILURE",
            metadata: {
              eventType: record.eventType,
              attempts: claimed.attempts,
              retryable,
            },
          });
        }
        getLogger().warn(
          { notificationId, attempts: claimed.attempts, err: message },
          "notification delivery permanently failed",
        );
        return; // terminal — do not retry forever
      }
      await this.db.securityNotifications.recordError(notificationId, message);
      if (this.enqueue) {
        try {
          await this.enqueue({
            queue: "notification-delivery",
            data: { notificationId, tenantId: record.tenantId },
            delayMs: DELIVERY_RETRY_DELAY_MS,
          });
        } catch {
          // The delivery sweep re-enqueues PENDING entries on its next pass.
        }
      }
    }
  }

  /**
   * B7 sweep: notifies on open findings (OPEN/CONFIRMED) that have not been
   * remediated within REMEDIATION_OVERDUE_DAYS. Dedup key is per finding per
   * month, so a stubbornly open finding re-notifies monthly.
   */
  async sweepRemediationOverdue(now = new Date()): Promise<{ created: number }> {
    const openedBefore = new Date(
      now.getTime() - REMEDIATION_OVERDUE_DAYS * 24 * 60 * 60 * 1000,
    );
    const month = now.toISOString().slice(0, 7); // year-month bucket
    return this.sweepTenants(
      (tenantId) =>
        this.db.securityFindings.listOverdueOpen(tenantId, openedBefore, 50),
      (finding) => ({
        type: "REMEDIATION_OVERDUE",
        key: `remediation-overdue:${finding.id}:${month}`,
        subject: `[Pre-Mortem AI] Open finding overdue for remediation: ${finding.ruleId}`,
        body:
          `A ${finding.severity} finding (${finding.ruleId}) in repository ` +
          `${finding.repository} has been open since ${finding.firstSeenAt.toISOString()} ` +
          `without remediation.`,
        metadata: {
          findingId: finding.id,
          severity: finding.severity,
          repository: finding.repository,
        },
      }),
    );
  }

  /**
   * B7 sweep: notifies on accepted risks (WONT_FIX/FALSE_POSITIVE) whose
   * acceptedRiskExpiresAt deadline has passed. Dedup key includes the
   * expiry timestamp, so extending the deadline yields a fresh notification.
   */
  async sweepAcceptedRiskExpiry(now = new Date()): Promise<{ created: number }> {
    return this.sweepTenants(
      (tenantId) =>
        this.db.securityFindings.listExpiredAcceptedRisks(tenantId, now, 50),
      (finding) => ({
        type: "ACCEPTED_RISK_EXPIRY",
        key: `accepted-risk-expiry:${finding.id}:${(finding.acceptedRiskExpiresAt ?? now).toISOString()}`,
        subject: `[Pre-Mortem AI] Accepted-risk expiry reached: ${finding.ruleId}`,
        body:
          `The accepted risk (${finding.status}) for the ${finding.severity} finding ` +
          `${finding.ruleId} in repository ${finding.repository} has reached its expiry — ` +
          `please review it again.`,
        metadata: {
          findingId: finding.id,
          status: finding.status,
          repository: finding.repository,
        },
      }),
    );
  }

  async get(tenantId: string, notificationId: string): Promise<SecurityNotificationDTO> {
    const record = requireFound(
      await this.db.securityNotifications.findByTenantAndId(tenantId, notificationId),
      "Security notification not found",
    );
    return this.toDto(record);
  }

  async list(
    tenantId: string,
    opts: ListOptions,
    filters: SecurityNotificationQueryInput,
  ): Promise<{ items: SecurityNotificationDTO[]; page: number; pageSize: number; total: number }> {
    const result = await this.db.securityNotifications.listByTenant(tenantId, opts, {
      status: filters.status,
      eventType: filters.eventType,
    });
    return {
      items: result.items.map((r) => this.toDto(r)),
      page: Math.floor(opts.skip / opts.limit) + 1,
      pageSize: opts.limit,
      total: result.total,
    };
  }

  /** Re-enqueues PENDING outbox entries whose delivery job was lost (B7). */
  async sweepPendingDelivery(olderThan: Date, limit = 50): Promise<number> {
    const pending = await this.db.securityNotifications.listPendingDelivery(olderThan, limit);
    let requeued = 0;
    for (const record of pending) {
      if (!this.enqueue) break;
      try {
        await this.enqueue({
          queue: "notification-delivery",
          data: { notificationId: record.id, tenantId: record.tenantId },
        });
        requeued += 1;
      } catch {
        break; // broker down — retry on the next sweep
      }
    }
    return requeued;
  }

  /**
   * B9 retention: removes terminal (SENT/FAILED) outbox entries older than
   * the cutoff. PENDING entries are never purged — they are either awaiting
   * delivery or failed loudly. Audited when anything is removed.
   */
  async purgeRetention(tenantId: string, olderThan: Date): Promise<number> {
    const removed = await this.db.securityNotifications.deleteOlderThan(tenantId, olderThan);
    if (removed > 0) {
      await this.audit.record(tenantId, SYSTEM_ACTOR, {
        action: "security.notifications.purged",
        resourceType: "security_notification",
        resourceId: tenantId,
        outcome: "SUCCESS",
        metadata: { removed, olderThan: olderThan.toISOString() },
      });
    }
    return removed;
  }

  /** Resolves the tenant's security recipients (admins + security roles). */
  private async resolveRecipients(tenantId: string): Promise<string[]> {
    const { items } = await this.db.memberships.listByTenant(tenantId, {
      skip: 0,
      limit: 200,
    });
    const adminMembers = items.filter((m) => RECIPIENT_ROLES.includes(m.role));
    if (adminMembers.length === 0) return [];
    const users = await this.db.users.listByIds(adminMembers.map((m) => m.userId));
    const emails = [
      ...new Set(
        users
          .filter((u) => u.status === "ACTIVE")
          .map((u) => u.email.toLowerCase()),
      ),
    ];
    return emails.slice(0, MAX_RECIPIENTS);
  }

  /** Iterates ACTIVE tenants and applies one bounded sweep per tenant. */
  private async sweepTenants(
    fetch: (tenantId: string) => Promise<SecurityFindingRecord[]>,
    toEvent: (finding: SecurityFindingRecord) => SecurityNotificationEvent,
  ): Promise<{ created: number }> {
    let created = 0;
    const { items: tenants } = await this.db.tenants.list({ skip: 0, limit: 100 });
    for (const tenant of tenants) {
      if (tenant.status !== "ACTIVE") continue;
      const findings = await fetch(tenant.id);
      for (const finding of findings) {
        const result = await this.notify(tenant.id, toEvent(finding));
        created += result.created;
      }
    }
    return { created };
  }

  /** Public DTO — dedupKey is internal bookkeeping, never exposed. */
  private toDto(record: SecurityNotificationRecord): SecurityNotificationDTO {
    return {
      id: record.id,
      eventType: record.eventType,
      subject: record.subject,
      body: record.body,
      recipientEmail: record.recipientEmail,
      status: record.status,
      attempts: record.attempts,
      sentAt: record.sentAt?.toISOString() ?? null,
      lastError: record.lastError ?? null,
      createdAt: record.createdAt.toISOString(),
      updatedAt: record.updatedAt.toISOString(),
    };
  }
}
