import {
  AlertDTO,
  AlertRuleDTO,
  AlertSeverity,
  AlertStatus,
  ListResponse,
  alertRuleCreateSchema,
  alertRuleUpdateSchema,
} from "@premortem/shared";
import { z } from "zod";
import { ApiError, requireFound } from "../errors";
import { EnqueueJob } from "../queue";
import { AlertRecord, AlertRuleRecord, Db, ListOptions } from "../repos";
import { AuditService } from "./auditService";
import { IncidentActor, IncidentService } from "./incidentService";
import { NotificationService } from "./notificationService";

export type AlertRuleCreateInput = z.infer<typeof alertRuleCreateSchema>;
export type AlertRuleUpdateInput = z.infer<typeof alertRuleUpdateSchema>;

/** System identity for automatic alert/incident actions. */
export const SYSTEM_ACTOR: IncidentActor = {
  id: "system",
  email: "system@premortem.local",
  role: "SYSTEM",
};

export interface AlertRuleFilters {
  projectId?: string;
  enabled?: boolean;
}

export interface AlertFilters {
  projectId?: string;
  ruleId?: string;
  statuses?: AlertStatus[];
  severity?: AlertSeverity;
}

export interface AlertEvaluationResult {
  ruleId: string;
  /** Whether the rule condition held during this evaluation. */
  firing: boolean;
  /** Aggregated value compared against the threshold (0 when no samples). */
  value: number;
  samples: number;
  alertId?: string;
  incidentId?: string;
}

function compareValue(
  value: number,
  operator: AlertRuleRecord["operator"],
  threshold: number,
): boolean {
  switch (operator) {
    case "GT":
      return value > threshold;
    case "GTE":
      return value >= threshold;
    case "LT":
      return value < threshold;
    case "LTE":
      return value <= threshold;
  }
}

/**
 * Stable alert fingerprint: rule + scope + evaluation bucket. One firing
 * alert per bucket — repeated evaluations inside the window increment the
 * counter instead of creating duplicates (deduplication requirement).
 */
export function alertDedupKey(
  rule: Pick<AlertRuleRecord, "id" | "projectId" | "environmentId" | "windowSeconds">,
  now: Date,
): string {
  const bucket = Math.floor(now.getTime() / (rule.windowSeconds * 1000));
  return [rule.id, rule.projectId ?? "*", rule.environmentId ?? "*", bucket].join("|");
}

/**
 * Alert rules and evaluation (Phase 6 Module 6). Rules are tenant-scoped and
 * evaluate only against monitoring samples ingested into the same tenant.
 * Firing alerts deduplicate by fingerprint; resolved alerts re-fire when the
 * condition recurs; suppression and acknowledgment are explicit, audited
 * operations. Auto-incidents and notification routing are delegated to the
 * incident and notification services.
 */
export class AlertService {
  constructor(
    private readonly db: Db,
    private readonly audit: AuditService,
    private readonly incidents: IncidentService,
    private readonly notifications: NotificationService,
    private readonly enqueue?: EnqueueJob,
    private readonly now: () => Date = () => new Date(),
  ) {}

  // -------------------------------------------------------------------------
  // Rules
  // -------------------------------------------------------------------------

  async createRule(
    tenantId: string,
    input: AlertRuleCreateInput,
    actor: IncidentActor,
  ): Promise<AlertRuleDTO> {
    await this.validateRuleScope(tenantId, input);
    const record = await this.db.alertRules.create({
      tenantId,
      name: input.name,
      description: input.description,
      projectId: input.projectId,
      environmentId: input.environmentId,
      metric: input.metric,
      operator: input.operator,
      threshold: input.threshold,
      windowSeconds: input.windowSeconds,
      severity: input.severity,
      enabled: input.enabled,
      autoCreateIncident: input.autoCreateIncident,
      notificationChannels: input.notificationChannels,
      createdBy: this.actorId(actor),
    });
    await this.audit.record(tenantId, this.auditCtx(actor), {
      action: "alert.rule.created",
      resourceType: "alert_rule",
      resourceId: record.id,
      outcome: "SUCCESS",
      metadata: { name: input.name, severity: input.severity, metric: input.metric },
    });
    return toAlertRuleDto(record);
  }

  async listRules(
    tenantId: string,
    opts: ListOptions,
    filters: AlertRuleFilters,
  ): Promise<ListResponse<AlertRuleDTO>> {
    const result = await this.db.alertRules.list(tenantId, opts, filters);
    return {
      items: result.items.map(toAlertRuleDto),
      page: Math.floor(opts.skip / opts.limit) + 1,
      pageSize: opts.limit,
      total: result.total,
    };
  }

  async getRule(tenantId: string, id: string): Promise<AlertRuleDTO> {
    return toAlertRuleDto(
      requireFound(
        await this.db.alertRules.findByTenantAndId(tenantId, id),
        "Alert rule not found",
      ),
    );
  }

  async updateRule(
    tenantId: string,
    id: string,
    input: AlertRuleUpdateInput,
    actor: IncidentActor,
  ): Promise<AlertRuleDTO> {
    const record = requireFound(
      await this.db.alertRules.findByTenantAndId(tenantId, id),
      "Alert rule not found",
    );
    if (
      input.projectId !== undefined ||
      input.environmentId !== undefined
    ) {
      await this.validateRuleScope(tenantId, {
        ...input,
        projectId: input.projectId ?? record.projectId,
        environmentId: input.environmentId ?? record.environmentId,
      });
    }
    await this.db.alertRules.update(record.id, {
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.description !== undefined ? { description: input.description } : {}),
      ...(input.projectId !== undefined ? { projectId: input.projectId } : {}),
      ...(input.environmentId !== undefined ? { environmentId: input.environmentId } : {}),
      ...(input.metric !== undefined ? { metric: input.metric } : {}),
      ...(input.operator !== undefined ? { operator: input.operator } : {}),
      ...(input.threshold !== undefined ? { threshold: input.threshold } : {}),
      ...(input.windowSeconds !== undefined ? { windowSeconds: input.windowSeconds } : {}),
      ...(input.severity !== undefined ? { severity: input.severity } : {}),
      ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
      ...(input.autoCreateIncident !== undefined
        ? { autoCreateIncident: input.autoCreateIncident }
        : {}),
      ...(input.notificationChannels !== undefined
        ? { notificationChannels: input.notificationChannels }
        : {}),
    });
    await this.audit.record(tenantId, this.auditCtx(actor), {
      action: "alert.rule.updated",
      resourceType: "alert_rule",
      resourceId: record.id,
      outcome: "SUCCESS",
      metadata: { name: input.name ?? record.name },
    });
    const fresh = requireFound(
      await this.db.alertRules.findByTenantAndId(tenantId, id),
    );
    return toAlertRuleDto(fresh);
  }

  async removeRule(
    tenantId: string,
    id: string,
    actor: IncidentActor,
  ): Promise<void> {
    const record = requireFound(
      await this.db.alertRules.findByTenantAndId(tenantId, id),
      "Alert rule not found",
    );
    await this.db.alertRules.remove(record.id);
    await this.audit.record(tenantId, this.auditCtx(actor), {
      action: "alert.rule.removed",
      resourceType: "alert_rule",
      resourceId: record.id,
      outcome: "SUCCESS",
      metadata: { name: record.name },
    });
  }

  // -------------------------------------------------------------------------
  // Evaluation (worker-driven)
  // -------------------------------------------------------------------------

  /**
   * Evaluates one enabled rule against the monitoring window. Fires /
   * re-fires / resolves the fingerprint alert, auto-creates an incident when
   * configured, and routes notifications on new alerts.
   */
  async evaluateRule(
    tenantId: string,
    ruleId: string,
  ): Promise<AlertEvaluationResult> {
    const rule = requireFound(
      await this.db.alertRules.findByTenantAndId(tenantId, ruleId),
      "Alert rule not found",
    );
    const now = this.now();
    const result: AlertEvaluationResult = { ruleId, firing: false, value: 0, samples: 0 };
    if (!rule.enabled) return result;

    const from = new Date(now.getTime() - rule.windowSeconds * 1000);
    const agg = await this.db.monitoringEvents.aggregateWindow(tenantId, {
      projectId: rule.projectId,
      environmentId: rule.environmentId,
      metric: rule.metric,
      from,
      to: now,
    });
    result.samples = agg.count;
    // errorCount accumulates over the window; all other metrics average.
    const value =
      agg.count === 0 ? 0 : rule.metric === "errorCount" ? agg.sum : agg.sum / agg.count;
    result.value = value;
    const firing = agg.count > 0 && compareValue(value, rule.operator, rule.threshold);
    result.firing = firing;

    const existing = (
      await this.db.alerts.list(tenantId, { skip: 0, limit: 100 }, {
        ruleId: rule.id,
        projectId: rule.projectId,
      })
    ).items;

    if (firing) {
      const suppressed = existing.find(
        (a) => a.status === "SUPPRESSED" && a.suppressUntil !== undefined && a.suppressUntil > now,
      );
      if (suppressed) return result; // condition holds but the alert is suppressed

      const { record: alert, created } = await this.db.alerts.upsertByDedupKey({
        tenantId,
        ruleId: rule.id,
        projectId: rule.projectId,
        environmentId: rule.environmentId,
        severity: rule.severity,
        status: "FIRING",
        dedupKey: alertDedupKey(rule, now),
        summary: `${rule.name}: ${rule.metric} ${rule.operator} ${rule.threshold} (aggregate ${value.toFixed(2)} over ${rule.windowSeconds}s)`,
        evaluationCount: 1,
        firstFiredAt: now,
        lastFiredAt: now,
      });
      result.alertId = alert.id;

      if (!created) {
        // Existing fingerprint: re-fire a resolved/suppressed alert; an
        // acknowledged alert stays acknowledged while the condition holds.
        if (
          alert.status === "RESOLVED" ||
          (alert.status === "SUPPRESSED" &&
            (alert.suppressUntil === undefined || alert.suppressUntil <= now))
        ) {
          await this.db.alerts.update(alert.id, {
            status: "FIRING",
            resolvedAt: undefined,
            suppressUntil: undefined,
          });
          await this.audit.record(tenantId, this.auditCtx(SYSTEM_ACTOR), {
            action: "alert.refired",
            resourceType: "alert",
            resourceId: alert.id,
            outcome: "SUCCESS",
            metadata: { ruleId: rule.id },
          });
        }
        return result;
      }

      await this.audit.record(tenantId, this.auditCtx(SYSTEM_ACTOR), {
        action: "alert.fired",
        resourceType: "alert",
        resourceId: alert.id,
        outcome: "SUCCESS",
        metadata: { ruleId: rule.id, severity: rule.severity },
      });

      if (rule.autoCreateIncident) {
        const incident = await this.incidents.createFromAlert(
          tenantId,
          {
            id: alert.id,
            ruleId: rule.id,
            severity: rule.severity,
            summary: `${rule.name} (${rule.severity})`,
            projectId: rule.projectId,
            environmentId: rule.environmentId,
          },
          SYSTEM_ACTOR,
        );
        if (incident) {
          await this.db.alerts.update(alert.id, { relatedIncidentId: incident.id });
          result.incidentId = incident.id;
        }
      }

      if (rule.notificationChannels.length > 0) {
        const deliveries = await this.notifications.route(
          tenantId,
          alert.id,
          rule.notificationChannels,
        );
        if (this.enqueue) {
          for (const delivery of deliveries) {
            await this.enqueue({
              queue: "notification-delivery",
              data: { tenantId, deliveryId: delivery.id },
            });
          }
        }
      }
    } else {
      // Condition cleared: resolve every non-suppressed active alert.
      for (const alert of existing) {
        if (alert.status === "RESOLVED") continue;
        if (
          alert.status === "SUPPRESSED" &&
          alert.suppressUntil !== undefined &&
          alert.suppressUntil > now
        ) {
          continue;
        }
        await this.db.alerts.update(alert.id, {
          status: "RESOLVED",
          resolvedAt: now,
        });
        await this.audit.record(tenantId, this.auditCtx(SYSTEM_ACTOR), {
          action: "alert.resolved",
          resourceType: "alert",
          resourceId: alert.id,
          outcome: "SUCCESS",
          metadata: { ruleId: rule.id },
        });
      }
    }
    return result;
  }

  /** Sweep helper: evaluates every enabled rule in the tenant. */
  async evaluateEnabledRules(tenantId: string): Promise<AlertEvaluationResult[]> {
    const rules = await this.db.alertRules.listEnabledByTenant(tenantId);
    const results: AlertEvaluationResult[] = [];
    for (const rule of rules) {
      results.push(await this.evaluateRule(tenantId, rule.id));
    }
    return results;
  }

  // -------------------------------------------------------------------------
  // Alerts
  // -------------------------------------------------------------------------

  async listAlerts(
    tenantId: string,
    opts: ListOptions,
    filters: AlertFilters,
  ): Promise<ListResponse<AlertDTO>> {
    const result = await this.db.alerts.list(tenantId, opts, {
      projectId: filters.projectId,
      ruleId: filters.ruleId,
      statuses: filters.statuses,
      severity: filters.severity,
    });
    const ruleNames = await this.ruleNamesById(
      tenantId,
      result.items.map((a) => a.ruleId),
    );
    return {
      items: result.items.map((a) => toAlertDto(a, ruleNames.get(a.ruleId) ?? "Unknown rule")),
      page: Math.floor(opts.skip / opts.limit) + 1,
      pageSize: opts.limit,
      total: result.total,
    };
  }

  async getAlert(tenantId: string, id: string): Promise<AlertDTO> {
    const alert = requireFound(
      await this.db.alerts.findByTenantAndId(tenantId, id),
      "Alert not found",
    );
    const rule = await this.db.alertRules.findByTenantAndId(tenantId, alert.ruleId);
    return toAlertDto(alert, rule?.name ?? "Unknown rule");
  }

  async acknowledge(
    tenantId: string,
    id: string,
    note: string | undefined,
    actor: IncidentActor,
  ): Promise<AlertDTO> {
    const alert = requireFound(
      await this.db.alerts.findByTenantAndId(tenantId, id),
      "Alert not found",
    );
    if (alert.status === "RESOLVED") {
      throw ApiError.badRequest("A resolved alert cannot be acknowledged");
    }
    await this.db.alerts.update(alert.id, {
      status: "ACKNOWLEDGED",
      acknowledgedBy: this.actorId(actor),
      acknowledgedAt: this.now(),
    });
    await this.audit.record(tenantId, this.auditCtx(actor), {
      action: "alert.acknowledged",
      resourceType: "alert",
      resourceId: alert.id,
      outcome: "SUCCESS",
      metadata: { note },
    });
    return this.getAlert(tenantId, alert.id);
  }

  async suppress(
    tenantId: string,
    id: string,
    durationSeconds: number,
    actor: IncidentActor,
  ): Promise<AlertDTO> {
    const alert = requireFound(
      await this.db.alerts.findByTenantAndId(tenantId, id),
      "Alert not found",
    );
    if (alert.status === "RESOLVED") {
      throw ApiError.badRequest("A resolved alert cannot be suppressed");
    }
    await this.db.alerts.update(alert.id, {
      status: "SUPPRESSED",
      suppressUntil: new Date(this.now().getTime() + durationSeconds * 1000),
    });
    await this.audit.record(tenantId, this.auditCtx(actor), {
      action: "alert.suppressed",
      resourceType: "alert",
      resourceId: alert.id,
      outcome: "SUCCESS",
      metadata: { durationSeconds },
    });
    return this.getAlert(tenantId, alert.id);
  }

  /** Notification delivery history for one alert (tenant-scoped). */
  async listDeliveries(tenantId: string, alertId: string) {
    return this.notifications.listByAlert(tenantId, alertId);
  }

  // -------------------------------------------------------------------------
  // Helpers
  // -------------------------------------------------------------------------

  private async validateRuleScope(
    tenantId: string,
    input: { projectId?: string; environmentId?: string },
  ): Promise<void> {
    if (input.environmentId !== undefined && input.projectId === undefined) {
      throw ApiError.badRequest("environmentId requires projectId");
    }
    if (input.projectId !== undefined) {
      const project = await this.db.projects.findByTenantAndId(tenantId, input.projectId);
      if (!project) throw ApiError.badRequest(`Unknown project: ${input.projectId}`);
    }
    if (input.environmentId !== undefined) {
      const environment = await this.db.environments.findByTenantAndId(
        tenantId,
        input.environmentId,
      );
      if (!environment) {
        throw ApiError.badRequest(`Unknown environment: ${input.environmentId}`);
      }
      if (input.projectId !== undefined && environment.projectId !== input.projectId) {
        throw ApiError.badRequest("Environment does not belong to the selected project");
      }
    }
  }

  private async ruleNamesById(
    tenantId: string,
    ids: string[],
  ): Promise<Map<string, string>> {
    const names = new Map<string, string>();
    for (const id of new Set(ids)) {
      const rule = await this.db.alertRules.findByTenantAndId(tenantId, id);
      if (rule) names.set(id, rule.name);
    }
    return names;
  }

  private actorId(actor: IncidentActor): string {
    return actor.id === "system" ? actor.email : actor.id;
  }

  private auditCtx(actor: IncidentActor): { actorId?: string; actorEmail: string } {
    return {
      actorId: actor.id === "system" ? undefined : actor.id,
      actorEmail: actor.email,
    };
  }
}

export function toAlertRuleDto(record: AlertRuleRecord): AlertRuleDTO {
  return {
    id: record.id,
    name: record.name,
    description: record.description,
    projectId: record.projectId,
    environmentId: record.environmentId,
    metric: record.metric,
    operator: record.operator,
    threshold: record.threshold,
    windowSeconds: record.windowSeconds,
    severity: record.severity,
    enabled: record.enabled,
    autoCreateIncident: record.autoCreateIncident,
    notificationChannels: record.notificationChannels,
    createdBy: record.createdBy,
    createdAt: record.createdAt.toISOString(),
    updatedAt: record.updatedAt.toISOString(),
  };
}

export function toAlertDto(record: AlertRecord, ruleName: string): AlertDTO {
  return {
    id: record.id,
    ruleId: record.ruleId,
    ruleName,
    projectId: record.projectId,
    environmentId: record.environmentId,
    severity: record.severity,
    status: record.status,
    dedupKey: record.dedupKey,
    summary: record.summary,
    evaluationCount: record.evaluationCount,
    firstFiredAt: record.firstFiredAt.toISOString(),
    lastFiredAt: record.lastFiredAt.toISOString(),
    resolvedAt: record.resolvedAt?.toISOString(),
    acknowledgedBy: record.acknowledgedBy,
    acknowledgedAt: record.acknowledgedAt?.toISOString(),
    suppressUntil: record.suppressUntil?.toISOString(),
    relatedIncidentId: record.relatedIncidentId,
  };
}
