import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  AlertRuleCreateInput,
  AlertService,
  SYSTEM_ACTOR,
} from "../../services/alertService";
import { AuditService } from "../../services/auditService";
import { IncidentService } from "../../services/incidentService";
import { NotificationService } from "../../services/notificationService";
import { Db } from "../../repos";
import { createFakeDb } from "../helpers/fakeDb";

/**
 * Phase 6 Module 6 — alert rules and evaluation. Firing alerts deduplicate
 * by fingerprint within an evaluation window, re-fire after resolution,
 * respect suppression, acknowledge explicitly and auto-create incidents /
 * route notifications on first fire.
 */
const TENANT = "tenant-1";
const ACTOR = { id: "user-1", email: "ops@test.org", role: "SUPER_ADMIN" };

async function seedProject(db: Db, tenantId: string, code: string) {
  return db.projects.create({
    tenantId,
    code,
    name: `${code} project`,
    techStack: [],
    criticality: "MEDIUM",
    status: "ACTIVE",
  });
}

describe("AlertService", () => {
  let db: Db;
  let audit: AuditService;
  let service: AlertService;
  let enqueue: ReturnType<typeof vi.fn>;
  let projectId: string;
  let now: Date;

  beforeEach(async () => {
    db = createFakeDb();
    audit = new AuditService(db);
    const incidents = new IncidentService(db, audit);
    const notifications = new NotificationService(db);
    enqueue = vi.fn(async () => {});
    now = new Date("2026-12-04T10:00:00Z");
    service = new AlertService(db, audit, incidents, notifications, enqueue, () => now);
    projectId = (await seedProject(db, TENANT, "PAY")).id;
  });

  const seedErrors = async (count: number, scopedProjectId: string = projectId) => {
    const values = Array.from({ length: count }, (_, i) => i + 1);
    await db.monitoringEvents.insertMany(
      values.map((value, i) => ({
        tenantId: TENANT,
        projectId: scopedProjectId,
        metric: "errorCount" as const,
        value,
        service: "payments-api",
        source: "PUSH" as const,
        occurredAt: new Date(now.getTime() - (values.length - i) * 1000),
        expiresAt: new Date(now.getTime() + 90 * 86_400_000),
      })),
    );
  };

  const createRule = async (overrides: Partial<AlertRuleCreateInput> = {}) =>
    service.createRule(
      TENANT,
      {
        name: "High error rate",
        metric: "errorCount",
        operator: "GT",
        threshold: 2,
        windowSeconds: 60,
        severity: "CRITICAL",
        enabled: true,
        autoCreateIncident: true,
        notificationChannels: ["PLATFORM"],
        ...overrides,
      },
      ACTOR,
    );

  it("validates rule scope against the tenant", async () => {
    const foreign = await seedProject(db, "tenant-2", "FOREIGN");
    await expect(createRule({ projectId: foreign.id })).rejects.toThrow(/Unknown project/);
    await expect(createRule({ environmentId: "env-1" })).rejects.toThrow(/requires projectId/);
  });

  it("evaluates only samples inside the rule scope and window", async () => {
    await seedErrors(3, projectId);
    const otherProject = await seedProject(db, TENANT, "OTHER");
    const scoped = await createRule({
      projectId: otherProject.id,
      autoCreateIncident: false,
      notificationChannels: [],
    });
    const result = await service.evaluateRule(TENANT, scoped.id);
    expect(result.firing).toBe(false);
    expect(result.samples).toBe(0);
  });

  it("fires an alert, auto-creates an incident and routes notifications", async () => {
    await seedErrors(3, projectId);
    const rule = await createRule();
    const result = await service.evaluateRule(TENANT, rule.id);
    expect(result.firing).toBe(true);
    expect(result.value).toBe(6); // errorCount accumulates over the window: 1+2+3
    expect(result.alertId).toBeTruthy();
    expect(result.incidentId).toBeTruthy();

    const alerts = await db.alerts.list(TENANT, { skip: 0, limit: 10 }, {});
    expect(alerts.total).toBe(1);
    expect(alerts.items[0]).toMatchObject({
      status: "FIRING",
      severity: "CRITICAL",
      evaluationCount: 1,
      relatedIncidentId: result.incidentId,
    });

    const createdIncident = await db.incidents.findByTenantAndId(TENANT, result.incidentId!);
    expect(createdIncident).toMatchObject({
      source: "ALERT",
      severity: "CRITICAL",
      priority: "P1",
      alertIds: [result.alertId],
    });

    const deliveries = await db.notificationDeliveries.listByAlert(result.alertId!);
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0].status).toBe("PENDING");
    expect(enqueue).toHaveBeenCalledTimes(1);
    expect(enqueue).toHaveBeenCalledWith(
      expect.objectContaining({ queue: "notification-delivery" }),
    );

    const firedAudits = await db.auditLogs.list(
      TENANT,
      { skip: 0, limit: 10 },
      { action: "alert.fired" },
    );
    expect(firedAudits.total).toBe(1);
  });

  it("deduplicates repeated evaluations inside the same window", async () => {
    await seedErrors(3, projectId);
    const rule = await createRule({ autoCreateIncident: false, notificationChannels: [] });
    const first = await service.evaluateRule(TENANT, rule.id);
    const second = await service.evaluateRule(TENANT, rule.id);
    expect(first.alertId).toBe(second.alertId);

    const alerts = await db.alerts.list(TENANT, { skip: 0, limit: 10 }, {});
    expect(alerts.total).toBe(1);
    expect(alerts.items[0].evaluationCount).toBe(2);
    const firedAudits = await db.auditLogs.list(
      TENANT,
      { skip: 0, limit: 10 },
      { action: "alert.fired" },
    );
    expect(firedAudits.total).toBe(1);
  });

  it("resolves alerts when the condition clears", async () => {
    await seedErrors(3, projectId);
    const rule = await createRule({ autoCreateIncident: false, notificationChannels: [] });
    await service.evaluateRule(TENANT, rule.id);
    now = new Date(now.getTime() + 120_000); // samples fall out of the 60s window
    const result = await service.evaluateRule(TENANT, rule.id);
    expect(result.firing).toBe(false);

    const alerts = await db.alerts.list(TENANT, { skip: 0, limit: 10 }, {});
    expect(alerts.items[0].status).toBe("RESOLVED");
    expect(alerts.items[0].resolvedAt).toBeTruthy();
    const resolvedAudits = await db.auditLogs.list(
      TENANT,
      { skip: 0, limit: 10 },
      { action: "alert.resolved" },
    );
    expect(resolvedAudits.total).toBe(1);
  });

  it("re-fires a previously resolved fingerprint when the condition recurs", async () => {
    await seedErrors(3, projectId);
    const rule = await createRule({ autoCreateIncident: false, notificationChannels: [] });
    const { alertId } = await service.evaluateRule(TENANT, rule.id);
    await db.alerts.update(alertId!, { status: "RESOLVED", resolvedAt: now });

    const reFired = await service.evaluateRule(TENANT, rule.id);
    expect(reFired.firing).toBe(true);
    const alert = await service.getAlert(TENANT, alertId!);
    expect(alert.status).toBe("FIRING");
    expect(alert.resolvedAt).toBeUndefined();
    const refiredAudits = await db.auditLogs.list(
      TENANT,
      { skip: 0, limit: 10 },
      { action: "alert.refired" },
    );
    expect(refiredAudits.total).toBe(1);
  });

  it("suppresses an alert and skips evaluation while suppressed", async () => {
    await seedErrors(3, projectId);
    const rule = await createRule({ autoCreateIncident: false, notificationChannels: [] });
    const { alertId } = await service.evaluateRule(TENANT, rule.id);

    const suppressed = await service.suppress(TENANT, alertId!, 3600, ACTOR);
    expect(suppressed.status).toBe("SUPPRESSED");
    expect(suppressed.suppressUntil).toBeTruthy();

    const result = await service.evaluateRule(TENANT, rule.id);
    expect(result.alertId).toBeUndefined(); // skipped — condition holds but suppressed
    const alerts = await db.alerts.list(TENANT, { skip: 0, limit: 10 }, {});
    expect(alerts.total).toBe(1);
    expect(alerts.items[0].status).toBe("SUPPRESSED");
    const suppressedAudits = await db.auditLogs.list(
      TENANT,
      { skip: 0, limit: 10 },
      { action: "alert.suppressed" },
    );
    expect(suppressedAudits.total).toBe(1);
  });

  it("acknowledges alerts and rejects acknowledging resolved ones", async () => {
    await seedErrors(3, projectId);
    const rule = await createRule({ autoCreateIncident: false, notificationChannels: [] });
    const { alertId } = await service.evaluateRule(TENANT, rule.id);

    const acknowledged = await service.acknowledge(TENANT, alertId!, "on it", ACTOR);
    expect(acknowledged.status).toBe("ACKNOWLEDGED");
    expect(acknowledged.acknowledgedBy).toBe(ACTOR.id);

    await db.alerts.update(alertId!, { status: "RESOLVED", resolvedAt: now });
    await expect(
      service.acknowledge(TENANT, alertId!, undefined, ACTOR),
    ).rejects.toThrow(/resolved alert/);
    await expect(service.suppress(TENANT, alertId!, 3600, ACTOR)).rejects.toThrow(
      /resolved alert/,
    );
  });

  it("keeps alerts tenant-scoped", async () => {
    await seedErrors(3, projectId);
    const rule = await createRule({ autoCreateIncident: false, notificationChannels: [] });
    const { alertId } = await service.evaluateRule(TENANT, rule.id);
    await expect(service.getAlert("tenant-2", alertId!)).rejects.toThrow(/Alert not found/);
    await expect(service.acknowledge("tenant-2", alertId!, undefined, ACTOR)).rejects.toThrow(
      /Alert not found/,
    );
    // Evaluation is driven by SYSTEM identity — keep the SYSTEM_ACTOR export
    // stable for worker use.
    expect(SYSTEM_ACTOR.id).toBe("system");
  });
});
