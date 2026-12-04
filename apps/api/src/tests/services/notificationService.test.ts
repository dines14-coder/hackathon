import { beforeEach, describe, expect, it, vi } from "vitest";
import { Role, UserStatus } from "@premortem/shared";
import { createLogger } from "../../logger";
import { EnqueueJob } from "../../queue";
import { Db, SecurityNotificationRecord } from "../../repos";
import { AuditService } from "../../services/auditService";
import {
  EmailDeliveryError,
  NotificationService,
  NotificationTransport,
  EmailDeliveryProvider,
  HttpEmailProvider,
  MAX_DELIVERY_ATTEMPTS,
  REMEDIATION_OVERDUE_DAYS,
  SecurityNotificationEvent,
  SecurityNotificationService,
} from "../../services/notificationService";
import { createFakeDb } from "../helpers/fakeDb";
import { HttpClient } from "@premortem/connectors";

createLogger("error");

/**
 * Security notification service tests (B7): durable outbox semantics.
 *
 * - Entries are recorded PENDING and only ever become SENT after the real
 *   provider accepts the email. Without a provider an attempt terminates
 *   FAILED — an outbox entry is never presented as delivered (spec B7).
 * - Delivery attempts, errors and results are persisted per record, and
 *   retries are bounded by MAX_DELIVERY_ATTEMPTS.
 * - (tenantId, dedupKey) idempotency means re-recording an event never
 *   duplicates an email.
 */
function makeService(
  db: Db,
  opts: {
    provider?: EmailDeliveryProvider;
    enqueue?: EnqueueJob;
  } = {},
) {
  const audit = new AuditService(db);
  const service = new SecurityNotificationService(
    db,
    audit,
    opts.provider,
    opts.enqueue,
    "security@premortem.local",
  );
  return { service, audit };
}

async function seedTenant(db: Db, name = "TestOrg"): Promise<string> {
  const tenant = await db.tenants.create({ name, slug: name.toLowerCase() });
  return tenant.id;
}

async function seedUser(
  db: Db,
  tenantId: string,
  email: string,
  role: Role,
  status: UserStatus = "ACTIVE",
) {
  const user = await db.users.create({
    email,
    passwordHash: "not-a-real-hash",
    name: email,
    status,
  });
  await db.memberships.create({ userId: user.id, tenantId, role });
  return user;
}

const criticalEvent: SecurityNotificationEvent = {
  type: "CRITICAL_FINDING",
  key: "critical-finding:f1",
  subject: "[Pre-Mortem AI] New critical finding: CVE-2024-1234",
  body: "A new CRITICAL finding (CVE-2024-1234) was detected in repository hemas/payments.",
  metadata: { findingId: "f1", repository: "hemas/payments" },
};

async function findRecord(db: Db, id: string): Promise<SecurityNotificationRecord> {
  const record = await db.securityNotifications.findById(id);
  if (!record) throw new Error(`notification ${id} not found`);
  return record;
}

describe("SecurityNotificationService.notify", () => {
  it("records PENDING outbox entries per security recipient and enqueues delivery", async () => {
    const db = createFakeDb();
    const enqueue = vi.fn<EnqueueJob>().mockResolvedValue(undefined);
    const { service } = makeService(db, { enqueue });
    const tenantId = await seedTenant(db);
    await seedUser(db, tenantId, "admin@test.org", "SUPER_ADMIN");
    await seedUser(db, tenantId, "sec@test.org", "SECURITY_ENGINEER");
    await seedUser(db, tenantId, "dev@test.org", "DEVELOPER"); // not a recipient

    const result = await service.notify(tenantId, criticalEvent);

    expect(result).toEqual({ created: 2 });
    const { items } = await db.securityNotifications.listByTenant(
      tenantId,
      { skip: 0, limit: 10 },
      {},
    );
    expect(items).toHaveLength(2);
    for (const record of items) {
      expect(record.status).toBe("PENDING");
      expect(record.attempts).toBe(0);
      expect(record.sentAt).toBeUndefined();
      expect(record.subject).toBe(criticalEvent.subject);
    }
    const emails = items.map((r) => r.recipientEmail).sort();
    expect(emails).toEqual(["admin@test.org", "sec@test.org"]);

    expect(enqueue).toHaveBeenCalledTimes(2);
    expect(enqueue.mock.calls[0][0].queue).toBe("notification-delivery");
    expect(enqueue.mock.calls[0][0].data).toMatchObject({ tenantId });

    const { items: audit } = await db.auditLogs.list(
      tenantId,
      { skip: 0, limit: 10 },
      { action: "security.notification.created" },
    );
    expect(audit).toHaveLength(2);
    expect(audit[0].outcome).toBe("INFO");
  });

  it("is idempotent per (tenant, dedupKey) — re-recording never duplicates an email", async () => {
    const db = createFakeDb();
    const enqueue = vi.fn<EnqueueJob>().mockResolvedValue(undefined);
    const { service } = makeService(db, { enqueue });
    const tenantId = await seedTenant(db);
    await seedUser(db, tenantId, "admin@test.org", "ORG_ADMIN");

    await service.notify(tenantId, criticalEvent);
    const second = await service.notify(tenantId, criticalEvent);

    expect(second).toEqual({ created: 0 });
    expect(await db.securityNotifications.countByTenant(tenantId)).toBe(1);
    expect(enqueue).toHaveBeenCalledTimes(1);
  });

  it("resolves only ACTIVE admin/security roles and dedupes shared emails", async () => {
    const db = createFakeDb();
    const enqueue = vi.fn<EnqueueJob>().mockResolvedValue(undefined);
    const { service } = makeService(db, { enqueue });
    const tenantId = await seedTenant(db);
    await seedUser(db, tenantId, "super@test.org", "SUPER_ADMIN");
    await seedUser(db, tenantId, "org@test.org", "ORG_ADMIN");
    await seedUser(db, tenantId, "engineer@test.org", "SECURITY_ENGINEER");
    await seedUser(db, tenantId, "disabled@test.org", "SUPER_ADMIN", "LOCKED");
    // Same person with two security roles — one email, one notification.
    const dual = await seedUser(db, tenantId, "dual@test.org", "ORG_ADMIN");
    await db.memberships.create({
      userId: dual.id,
      tenantId,
      role: "SECURITY_ENGINEER",
    });
    await seedUser(db, tenantId, "viewer@test.org", "VIEWER");

    await service.notify(tenantId, criticalEvent);

    const { items } = await db.securityNotifications.listByTenant(
      tenantId,
      { skip: 0, limit: 25 },
      {},
    );
    expect(items.map((r) => r.recipientEmail).sort()).toEqual([
      "dual@test.org",
      "engineer@test.org",
      "org@test.org",
      "super@test.org",
    ]);
  });

  it("caps recipients at 20 per event", async () => {
    const db = createFakeDb();
    const enqueue = vi.fn<EnqueueJob>().mockResolvedValue(undefined);
    const { service } = makeService(db, { enqueue });
    const tenantId = await seedTenant(db);
    for (let i = 0; i < 25; i += 1) {
      await seedUser(db, tenantId, `admin${i}@test.org`, "SUPER_ADMIN");
    }

    const result = await service.notify(tenantId, criticalEvent);

    expect(result.created).toBe(20);
    expect(await db.securityNotifications.countByTenant(tenantId)).toBe(20);
  });

  it("records nothing when the tenant has no security recipients", async () => {
    const db = createFakeDb();
    const enqueue = vi.fn<EnqueueJob>().mockResolvedValue(undefined);
    const { service } = makeService(db, { enqueue });
    const tenantId = await seedTenant(db);
    await seedUser(db, tenantId, "dev@test.org", "DEVELOPER");

    const result = await service.notify(tenantId, criticalEvent);

    expect(result).toEqual({ created: 0 });
    expect(await db.securityNotifications.countByTenant(tenantId)).toBe(0);
    expect(enqueue).not.toHaveBeenCalled();
  });

  it("swallows enqueue failures — the PENDING entry stays for the delivery sweep", async () => {
    const db = createFakeDb();
    const enqueue = vi
      .fn<EnqueueJob>()
      .mockRejectedValue(new Error("broker down"));
    const { service } = makeService(db, { enqueue });
    const tenantId = await seedTenant(db);
    await seedUser(db, tenantId, "admin@test.org", "SUPER_ADMIN");

    const result = await service.notify(tenantId, criticalEvent);

    expect(result).toEqual({ created: 1 });
    const { items } = await db.securityNotifications.listByTenant(
      tenantId,
      { skip: 0, limit: 10 },
      {},
    );
    expect(items[0].status).toBe("PENDING"); // durable outbox, not lost
  });

  it("rejects unknown event types", async () => {
    const db = createFakeDb();
    const { service } = makeService(db);
    const tenantId = await seedTenant(db);

    await expect(
      service.notify(tenantId, {
        ...criticalEvent,
        type: "NOT_A_REAL_EVENT" as never,
      }),
    ).rejects.toThrow(/Unknown notification event type/);
  });
});

describe("SecurityNotificationService.deliver", () => {
  it("marks SENT only after the provider accepts the email and persists sentAt", async () => {
    const db = createFakeDb();
    const enqueue = vi.fn<EnqueueJob>().mockResolvedValue(undefined);
    const provider: EmailDeliveryProvider = {
      deliver: vi.fn().mockResolvedValue(undefined),
    };
    const { service } = makeService(db, { enqueue, provider });
    const tenantId = await seedTenant(db);
    await seedUser(db, tenantId, "admin@test.org", "SUPER_ADMIN");
    await service.notify(tenantId, criticalEvent);
    const { items } = await db.securityNotifications.listByTenant(
      tenantId,
      { skip: 0, limit: 10 },
      {},
    );

    await service.deliver(items[0].id);

    const record = await findRecord(db, items[0].id);
    expect(record.status).toBe("SENT");
    expect(record.sentAt).toBeInstanceOf(Date);
    expect(record.attempts).toBe(1);
    expect(provider.deliver).toHaveBeenCalledWith({
      to: "admin@test.org",
      from: "security@premortem.local",
      subject: criticalEvent.subject,
      text: criticalEvent.body,
    });

    const { items: audit } = await db.auditLogs.list(
      tenantId,
      { skip: 0, limit: 10 },
      { action: "security.notification.sent" },
    );
    expect(audit).toHaveLength(1);
    expect(audit[0].outcome).toBe("SUCCESS");
  });

  it("retries bounded attempts, persisting each error, then terminates FAILED", async () => {
    const db = createFakeDb();
    const enqueue = vi.fn<EnqueueJob>().mockResolvedValue(undefined);
    const provider: EmailDeliveryProvider = {
      deliver: vi.fn().mockRejectedValue(new Error("provider 503")),
    };
    const { service } = makeService(db, { enqueue, provider });
    const tenantId = await seedTenant(db);
    await seedUser(db, tenantId, "admin@test.org", "SUPER_ADMIN");
    await service.notify(tenantId, criticalEvent);
    const { items } = await db.securityNotifications.listByTenant(
      tenantId,
      { skip: 0, limit: 10 },
      {},
    );

    for (let attempt = 1; attempt <= MAX_DELIVERY_ATTEMPTS; attempt += 1) {
      await service.deliver(items[0].id);
      const record = await findRecord(db, items[0].id);
      expect(record.attempts).toBe(attempt);
      if (attempt < MAX_DELIVERY_ATTEMPTS) {
        expect(record.status).toBe("PENDING");
        expect(record.lastError).toContain("provider 503");
      }
    }

    const record = await findRecord(db, items[0].id);
    expect(record.status).toBe("FAILED");
    expect(record.lastError).toContain("provider 503");
    expect(record.sentAt).toBeUndefined();

    // Retryable failures re-enqueue with the retry delay; the terminal
    // failure does not re-enqueue and the provider is never called again.
    const delayedEnqueues = enqueue.mock.calls.filter(([job]) => job.delayMs === 30_000);
    expect(delayedEnqueues).toHaveLength(MAX_DELIVERY_ATTEMPTS - 1);
    await service.deliver(items[0].id);
    expect(provider.deliver).toHaveBeenCalledTimes(MAX_DELIVERY_ATTEMPTS);

    const { items: audit } = await db.auditLogs.list(
      tenantId,
      { skip: 0, limit: 10 },
      { action: "security.notification.failed" },
    );
    expect(audit).toHaveLength(1);
    expect(audit[0].outcome).toBe("FAILURE");
  });

  it("terminates FAILED without a provider — never faked as delivered", async () => {
    const db = createFakeDb();
    const enqueue = vi.fn<EnqueueJob>().mockResolvedValue(undefined);
    const { service } = makeService(db, { enqueue });
    const tenantId = await seedTenant(db);
    await seedUser(db, tenantId, "admin@test.org", "SUPER_ADMIN");
    await service.notify(tenantId, criticalEvent);
    const { items } = await db.securityNotifications.listByTenant(
      tenantId,
      { skip: 0, limit: 10 },
      {},
    );

    await service.deliver(items[0].id);

    const record = await findRecord(db, items[0].id);
    expect(record.status).toBe("FAILED");
    expect(record.lastError).toBe("no email delivery provider configured");
    expect(record.sentAt).toBeUndefined();

    const { items: audit } = await db.auditLogs.list(
      tenantId,
      { skip: 0, limit: 10 },
      { action: "security.notification.failed" },
    );
    expect(audit).toHaveLength(1);
  });

  it("is an idempotent no-op for terminal entries and unknown ids", async () => {
    const db = createFakeDb();
    const enqueue = vi.fn<EnqueueJob>().mockResolvedValue(undefined);
    const provider: EmailDeliveryProvider = {
      deliver: vi.fn().mockResolvedValue(undefined),
    };
    const { service } = makeService(db, { enqueue, provider });
    const tenantId = await seedTenant(db);
    await seedUser(db, tenantId, "admin@test.org", "SUPER_ADMIN");
    await service.notify(tenantId, criticalEvent);
    const { items } = await db.securityNotifications.listByTenant(
      tenantId,
      { skip: 0, limit: 10 },
      {},
    );

    await service.deliver(items[0].id);
    await service.deliver(items[0].id); // already SENT

    const record = await findRecord(db, items[0].id);
    expect(record.status).toBe("SENT");
    expect(record.attempts).toBe(1);
    expect(provider.deliver).toHaveBeenCalledTimes(1);

    await expect(service.deliver("missing-notification")).resolves.toBeUndefined();
  });

  it("terminates FAILED immediately on non-retryable provider rejections (gap 10)", async () => {
    const db = createFakeDb();
    const enqueue = vi.fn<EnqueueJob>().mockResolvedValue(undefined);
    const provider: EmailDeliveryProvider = {
      deliver: vi.fn().mockRejectedValue(new EmailDeliveryError("provider 422", false)),
    };
    const { service } = makeService(db, { enqueue, provider });
    const tenantId = await seedTenant(db);
    await seedUser(db, tenantId, "admin@test.org", "SUPER_ADMIN");
    await service.notify(tenantId, criticalEvent);
    const { items } = await db.securityNotifications.listByTenant(
      tenantId,
      { skip: 0, limit: 10 },
      {},
    );

    await service.deliver(items[0].id);

    // A permanent rejection fails on the FIRST attempt — retrying cannot
    // help, and the entry is visible instead of burning attempts silently.
    const record = await findRecord(db, items[0].id);
    expect(record.status).toBe("FAILED");
    expect(record.attempts).toBe(1);
    expect(record.lastError).toContain("provider 422");
    expect(record.sentAt).toBeUndefined();
    expect(provider.deliver).toHaveBeenCalledTimes(1);
    // No retry re-enqueue for a non-retryable failure.
    const retryEnqueues = enqueue.mock.calls.filter(([job]) => job.delayMs === 30_000);
    expect(retryEnqueues).toHaveLength(0);
  });
});

describe("HttpEmailProvider failure classification (gap 10)", () => {
  const input = {
    to: "admin@test.org",
    from: "security@premortem.local",
    subject: "subj",
    text: "body",
  };

  it("classifies 5xx/429/408 as retryable", async () => {
    for (const status of [500, 502, 503, 429, 408]) {
      const http = {
        request: vi.fn().mockResolvedValue({ status }),
      } as unknown as HttpClient;
      const provider = new HttpEmailProvider(http, "https://mail.test/send", "tok");

      await expect(provider.deliver(input)).rejects.toMatchObject({
        name: "EmailDeliveryError",
        retryable: true,
      });
    }
  });

  it("classifies other 4xx as non-retryable", async () => {
    for (const status of [400, 401, 403, 404, 422]) {
      const http = {
        request: vi.fn().mockResolvedValue({ status }),
      } as unknown as HttpClient;
      const provider = new HttpEmailProvider(http, "https://mail.test/send");

      await expect(provider.deliver(input)).rejects.toMatchObject({
        name: "EmailDeliveryError",
        retryable: false,
      });
    }
  });

  it("classifies transport errors as retryable", async () => {
    const http = {
      request: vi.fn().mockRejectedValue(new Error("ECONNREFUSED")),
    } as unknown as HttpClient;
    const provider = new HttpEmailProvider(http, "https://mail.test/send");

    await expect(provider.deliver(input)).rejects.toMatchObject({
      name: "EmailDeliveryError",
      retryable: true,
    });
  });
});

describe("SecurityNotificationService sweeps (B7)", () => {
  it("notifies overdue open findings, deduped per finding per month", async () => {
    const db = createFakeDb();
    const enqueue = vi.fn<EnqueueJob>().mockResolvedValue(undefined);
    const { service } = makeService(db, { enqueue });
    const tenantId = await seedTenant(db);
    await seedUser(db, tenantId, "admin@test.org", "SUPER_ADMIN");

    const scan = await db.securityScans.create({
      tenantId,
      scanner: "TRIVY",
      repository: "hemas/payments",
      trigger: "MANUAL",
      status: "COMPLETED",
      outcome: "COMPLETED",
      findingsCount: 0,
      severityCounts: {},
    });
    await db.securityFindings.upsertMany([
      {
        tenantId,
        scanId: scan.id,
        dedupKey: "trivy:old",
        scanner: "TRIVY",
        ruleId: "CVE-2024-0001",
        severity: "HIGH",
        filePath: "package.json",
        repository: "hemas/payments",
        branch: "main",
        commitSha: "abc123def456",
        message: "old vulnerable dependency",
      },
      {
        tenantId,
        scanId: scan.id,
        dedupKey: "trivy:recent",
        scanner: "TRIVY",
        ruleId: "CVE-2024-0002",
        severity: "HIGH",
        filePath: "package.json",
        repository: "hemas/payments",
        branch: "main",
        commitSha: "abc123def456",
        message: "recent finding",
      },
    ]);
    const { items: findings } = await db.securityFindings.list(
      tenantId,
      { skip: 0, limit: 10 },
      {},
    );
    const [oldFinding, recentFinding] = findings.sort((a, b) =>
      a.ruleId.localeCompare(b.ruleId),
    );
    const overdueMs = (REMEDIATION_OVERDUE_DAYS + 1) * 24 * 60 * 60 * 1000;
    (await db.securityFindings.findById(oldFinding.id))!.firstSeenAt = new Date(
      Date.now() - overdueMs,
    );
    // Still recent even when the sweep clock advances a month.
    (await db.securityFindings.findById(recentFinding.id))!.firstSeenAt = new Date(
      Date.now() + 40 * 24 * 60 * 60 * 1000,
    );

    const first = await service.sweepRemediationOverdue();
    expect(first.created).toBe(1);

    const { items: notifications } = await db.securityNotifications.listByTenant(
      tenantId,
      { skip: 0, limit: 10 },
      { eventType: "REMEDIATION_OVERDUE" },
    );
    expect(notifications).toHaveLength(1);
    expect(notifications[0].body).toContain("CVE-2024-0001");

    // Same month: the dedup key holds — no repeat emails.
    expect((await service.sweepRemediationOverdue()).created).toBe(0);

    // Next month: a new monthly bucket re-notifies.
    const nextMonth = await service.sweepRemediationOverdue(
      new Date(Date.now() + 35 * 24 * 60 * 60 * 1000),
    );
    expect(nextMonth.created).toBe(1);
  });

  it("notifies expired accepted risks, deduped per finding per expiry", async () => {
    const db = createFakeDb();
    const enqueue = vi.fn<EnqueueJob>().mockResolvedValue(undefined);
    const { service } = makeService(db, { enqueue });
    const tenantId = await seedTenant(db);
    await seedUser(db, tenantId, "admin@test.org", "SUPER_ADMIN");

    const scan = await db.securityScans.create({
      tenantId,
      scanner: "TRIVY",
      repository: "hemas/payments",
      trigger: "MANUAL",
      status: "COMPLETED",
      outcome: "COMPLETED",
      findingsCount: 0,
      severityCounts: {},
    });
    await db.securityFindings.upsertMany([
      {
        tenantId,
        scanId: scan.id,
        dedupKey: "trivy:expired",
        scanner: "TRIVY",
        ruleId: "CVE-2024-0003",
        severity: "LOW",
        filePath: "package.json",
        repository: "hemas/payments",
        branch: "main",
        commitSha: "abc123def456",
        message: "expired acceptance",
      },
      {
        tenantId,
        scanId: scan.id,
        dedupKey: "trivy:future",
        scanner: "TRIVY",
        ruleId: "CVE-2024-0004",
        severity: "LOW",
        filePath: "package.json",
        repository: "hemas/payments",
        branch: "main",
        commitSha: "abc123def456",
        message: "still accepted",
      },
    ]);
    const { items: findings } = await db.securityFindings.list(
      tenantId,
      { skip: 0, limit: 10 },
      {},
    );
    const [expired, future] = findings.sort((a, b) => a.ruleId.localeCompare(b.ruleId));
    const past = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const later = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
    const expiredRecord = (await db.securityFindings.findById(expired.id))!;
    expiredRecord.status = "WONT_FIX";
    expiredRecord.acceptedRiskExpiresAt = past;
    const futureRecord = (await db.securityFindings.findById(future.id))!;
    futureRecord.status = "FALSE_POSITIVE";
    futureRecord.acceptedRiskExpiresAt = later;

    const result = await service.sweepAcceptedRiskExpiry();
    expect(result.created).toBe(1);

    const { items: notifications } = await db.securityNotifications.listByTenant(
      tenantId,
      { skip: 0, limit: 10 },
      { eventType: "ACCEPTED_RISK_EXPIRY" },
    );
    expect(notifications).toHaveLength(1);
    expect(notifications[0].body).toContain("CVE-2024-0003");

    // Deduped per expiry timestamp — same expiry re-notifies never.
    expect((await service.sweepAcceptedRiskExpiry()).created).toBe(0);
  });

  it("re-enqueues PENDING entries whose delivery job was lost", async () => {
    const db = createFakeDb();
    const enqueue = vi.fn<EnqueueJob>().mockResolvedValue(undefined);
    const { service } = makeService(db, { enqueue });
    const tenantId = await seedTenant(db);
    await seedUser(db, tenantId, "admin@test.org", "SUPER_ADMIN");
    await service.notify(tenantId, criticalEvent);
    const { items } = await db.securityNotifications.listByTenant(
      tenantId,
      { skip: 0, limit: 10 },
      {},
    );
    const old = new Date(Date.now() - 10 * 60 * 1000);
    (await findRecord(db, items[0].id)).updatedAt = old;

    const requeued = await service.sweepPendingDelivery(
      new Date(Date.now() - 2 * 60 * 1000),
      50,
    );

    expect(requeued).toBe(1);
    expect(enqueue).toHaveBeenLastCalledWith({
      queue: "notification-delivery",
      data: { notificationId: items[0].id, tenantId },
    });
  });

  it("skips tenants that are not ACTIVE", async () => {
    const db = createFakeDb();
    const enqueue = vi.fn<EnqueueJob>().mockResolvedValue(undefined);
    const { service } = makeService(db, { enqueue });
    const tenantId = await seedTenant(db, "InactiveOrg");
    await seedUser(db, tenantId, "admin@test.org", "SUPER_ADMIN");
    // Force the tenant inactive — sweeps must skip it.
    (await db.tenants.findById(tenantId))!.status = "SUSPENDED";

    const scan = await db.securityScans.create({
      tenantId,
      scanner: "TRIVY",
      repository: "hemas/payments",
      trigger: "MANUAL",
      status: "COMPLETED",
      outcome: "COMPLETED",
      findingsCount: 0,
      severityCounts: {},
    });
    await db.securityFindings.upsertMany([
      {
        tenantId,
        scanId: scan.id,
        dedupKey: "trivy:old",
        scanner: "TRIVY",
        ruleId: "CVE-2024-0005",
        severity: "HIGH",
        filePath: "package.json",
        repository: "hemas/payments",
        branch: "main",
        commitSha: "abc123def456",
        message: "old",
      },
    ]);
    const { items: findings } = await db.securityFindings.list(
      tenantId,
      { skip: 0, limit: 10 },
      {},
    );
    (await db.securityFindings.findById(findings[0].id))!.firstSeenAt = new Date(
      Date.now() - (REMEDIATION_OVERDUE_DAYS + 1) * 24 * 60 * 60 * 1000,
    );

    expect((await service.sweepRemediationOverdue()).created).toBe(0);
    expect(enqueue).not.toHaveBeenCalled();
  });
});

describe("SecurityNotificationService.purgeRetention", () => {
  it("purges only terminal outbox entries older than the cutoff and audits it", async () => {
    const db = createFakeDb();
    const enqueue = vi.fn<EnqueueJob>().mockResolvedValue(undefined);
    const provider: EmailDeliveryProvider = {
      deliver: vi.fn().mockResolvedValue(undefined),
    };
    const { service } = makeService(db, { enqueue, provider });
    const tenantId = await seedTenant(db);
    await seedUser(db, tenantId, "admin@test.org", "SUPER_ADMIN");
    await service.notify(tenantId, criticalEvent);
    await service.notify(tenantId, {
      ...criticalEvent,
      key: "critical-finding:f2",
    });
    const { items } = await db.securityNotifications.listByTenant(
      tenantId,
      { skip: 0, limit: 10 },
      {},
    );
    const old = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000);
    // One entry delivered long ago, one left PENDING, one kept recent.
    const [sentEntry, pendingEntry] = items;
    await service.deliver(sentEntry.id);
    (await findRecord(db, sentEntry.id)).updatedAt = old;
    (await findRecord(db, pendingEntry.id)).updatedAt = old;

    const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const removed = await service.purgeRetention(tenantId, cutoff);

    expect(removed).toBe(1); // only the terminal SENT entry
    expect(await db.securityNotifications.findById(pendingEntry.id)).not.toBeNull();

    const { items: audit } = await db.auditLogs.list(
      tenantId,
      { skip: 0, limit: 10 },
      { action: "security.notifications.purged" },
    );
    expect(audit).toHaveLength(1);
    expect(audit[0].metadata).toMatchObject({ removed: 1 });

    // A second purge with nothing to remove stays silent.
    expect(await service.purgeRetention(tenantId, cutoff)).toBe(0);
  });
});

describe("SecurityNotificationService reads", () => {
  it("lists and gets tenant-scoped DTOs without exposing dedupKey", async () => {
    const db = createFakeDb();
    const { service } = makeService(db);
    const tenantA = await seedTenant(db, "OrgA");
    const tenantB = await seedTenant(db, "OrgB");
    await seedUser(db, tenantA, "admin-a@test.org", "SUPER_ADMIN");
    await seedUser(db, tenantB, "admin-b@test.org", "SUPER_ADMIN");
    await service.notify(tenantA, criticalEvent);
    await service.notify(tenantB, {
      ...criticalEvent,
      key: "critical-finding:f2",
    });
    const { items: aItems } = await db.securityNotifications.listByTenant(
      tenantA,
      { skip: 0, limit: 10 },
      {},
    );

    const dto = await service.get(tenantA, aItems[0].id);
    expect(dto.status).toBe("PENDING");
    expect(dto.recipientEmail).toBe("admin-a@test.org");
    expect(dto).not.toHaveProperty("dedupKey");
    expect(dto).not.toHaveProperty("tenantId");

    // Cross-tenant reads are refused.
    await expect(service.get(tenantB, aItems[0].id)).rejects.toMatchObject({
      status: 404,
    });
    const listed = await service.list(
      tenantA,
      { skip: 0, limit: 10 },
      { eventType: "CRITICAL_FINDING" },
    );
    expect(listed.total).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// Phase 6 Module 6 — alert notification routing and delivery (union tests)
// ---------------------------------------------------------------------------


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
