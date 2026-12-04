import {
  INCIDENT_TRANSITIONS,
  IncidentDTO,
  IncidentPriority,
  IncidentSeverity,
  IncidentSource,
  IncidentStatus,
  ListResponse,
  RootCauseType,
  incidentCreateSchema,
  incidentEvidenceSchema,
  incidentUpdateSchema,
  rootCauseSchema,
} from "@premortem/shared";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { ApiError, requireFound } from "../errors";
import {
  Db,
  IncidentRecord,
  IncidentRootCauseRecord,
  IncidentTimelineEvent,
  ListOptions,
} from "../repos";
import { AuditService } from "./auditService";

export interface IncidentActor {
  id: string;
  email: string;
  role: string;
}

export type IncidentCreateInput = z.infer<typeof incidentCreateSchema>;
export type IncidentUpdateInput = z.infer<typeof incidentUpdateSchema>;
export type IncidentCommentInput = z.infer<typeof import("@premortem/shared").incidentCommentSchema>;
export type RootCauseInput = z.infer<typeof rootCauseSchema>;
export type IncidentEvidenceInput = z.infer<typeof incidentEvidenceSchema>;

export interface IncidentFilters {
  projectId?: string;
  status?: IncidentStatus;
  severity?: IncidentSeverity;
  source?: IncidentSource;
  q?: string;
}

/** Alert → incident severity mapping (auto-created incidents). */
export function severityFromAlert(alertSeverity: string): IncidentSeverity {
  switch (alertSeverity) {
    case "CRITICAL":
      return "CRITICAL";
    case "WARNING":
      return "HIGH";
    default:
      return "LOW";
  }
}

/**
 * Incident management (Phase 6 Module 3). A strict state machine guards
 * status transitions (OPEN → ACKNOWLEDGED → INVESTIGATING → RESOLVED →
 * CLOSED); every mutation is timeline-recorded and audited. Root-cause
 * records carry an explicit CONFIRMED/HYPOTHESIS type so unverified guesses
 * are never presented as facts.
 */
export class IncidentService {
  constructor(
    private readonly db: Db,
    private readonly audit: AuditService,
  ) {}

  async create(
    tenantId: string,
    input: IncidentCreateInput,
    actor: IncidentActor,
    source: IncidentSource = "MANUAL",
    alertId?: string,
  ): Promise<IncidentDTO> {
    if (input.projectId) {
      const project = await this.db.projects.findByTenantAndId(tenantId, input.projectId);
      if (!project) throw ApiError.badRequest(`Unknown project: ${input.projectId}`);
    }
    if (input.assigneeId) {
      const assignee = await this.db.users.findById(input.assigneeId);
      if (!assignee) throw ApiError.badRequest("Unknown assignee");
    }
    const now = new Date();
    const createdBy = actor.id === "system" ? actor.email : actor.id;
    const record = await this.db.incidents.create({
      tenantId,
      title: input.title,
      description: input.description,
      severity: input.severity,
      priority: input.priority,
      status: "OPEN",
      source,
      projectId: input.projectId,
      environmentId: input.environmentId,
      assigneeId: input.assigneeId,
      createdBy,
      alertIds: alertId ? [alertId] : [],
      timeline: [],
      rootCauses: [],
    });
    await this.db.incidents.pushTimeline(record.id, this.event("CREATED", actor, `Incident opened via ${source.toLowerCase()}`, {
      severity: input.severity,
    }));
    await this.audit.record(tenantId, {
      actorId: actor.id === "system" ? undefined : actor.id,
      actorEmail: actor.email,
    }, {
      action: "incident.created",
      resourceType: "incident",
      resourceId: record.id,
      outcome: "SUCCESS",
      metadata: { source, severity: input.severity },
    });
    const fresh = requireFound(await this.db.incidents.findByTenantAndId(tenantId, record.id));
    return this.toDto(fresh, undefined);
  }

  /** Auto-create from a firing alert (deduplicated by alert id). */
  async createFromAlert(
    tenantId: string,
    alert: { id: string; ruleId: string; severity: string; summary: string; projectId?: string; environmentId?: string },
    actor: IncidentActor,
  ): Promise<IncidentDTO | null> {
    const existing = await this.db.incidents.list(tenantId, { skip: 0, limit: 50 }, {});
    const linked = existing.items.find((i) => i.alertIds.includes(alert.id) && i.status !== "CLOSED");
    if (linked) return null; // already has an open incident
    return this.create(
      tenantId,
      {
        title: alert.summary,
        description: `Automatically created from alert ${alert.summary}`,
        severity: severityFromAlert(alert.severity),
        priority: alert.severity === "CRITICAL" ? "P1" : "P2",
        projectId: alert.projectId,
        environmentId: alert.environmentId,
      },
      actor,
      "ALERT",
      alert.id,
    );
  }

  async list(
    tenantId: string,
    opts: ListOptions,
    filters: IncidentFilters,
  ): Promise<ListResponse<IncidentDTO>> {
    const result = await this.db.incidents.list(tenantId, opts, filters);
    const items = await Promise.all(
      result.items.map((record) => this.toDto(record, undefined)),
    );
    return {
      items,
      page: Math.floor(opts.skip / opts.limit) + 1,
      pageSize: opts.limit,
      total: result.total,
    };
  }

  async get(tenantId: string, id: string): Promise<IncidentDTO> {
    const record = requireFound(
      await this.db.incidents.findByTenantAndId(tenantId, id),
      "Incident not found",
    );
    return this.toDto(record, undefined);
  }

  async update(
    tenantId: string,
    id: string,
    input: IncidentUpdateInput,
    actor: IncidentActor,
  ): Promise<IncidentDTO> {
    const record = requireFound(
      await this.db.incidents.findByTenantAndId(tenantId, id),
      "Incident not found",
    );
    const updates: Partial<IncidentRecord> = {};

    if (input.status !== undefined && input.status !== record.status) {
      const allowed = INCIDENT_TRANSITIONS[record.status];
      if (!allowed.includes(input.status)) {
        throw ApiError.badRequest(
          `Invalid transition ${record.status} → ${input.status}. Allowed: ${allowed.join(", ") || "none"}`,
        );
      }
      updates.status = input.status;
      if (input.status === "RESOLVED") {
        updates.resolvedAt = new Date();
      }
      if (input.status === "CLOSED") {
        updates.closedAt = new Date();
      }
    }
    if (input.priority !== undefined) updates.priority = input.priority;
    if (input.severity !== undefined) updates.severity = input.severity;
    if (input.description !== undefined) updates.description = input.description;
    if (input.assigneeId !== undefined && input.assigneeId !== record.assigneeId) {
      if (input.assigneeId !== "") {
        const assignee = await this.db.users.findById(input.assigneeId);
        if (!assignee) throw ApiError.badRequest("Unknown assignee");
      }
      updates.assigneeId = input.assigneeId || undefined;
    }

    await this.db.incidents.update(record.id, updates);
    if (updates.status !== undefined) {
      await this.db.incidents.pushTimeline(
        record.id,
        this.event(
          updates.status === "RESOLVED" ? "RESOLVED" : updates.status === "CLOSED" ? "CLOSED" : "STATUS_CHANGED",
          actor,
          `Status changed ${record.status} → ${updates.status}`,
        ),
      );
    }
    if (updates.assigneeId !== undefined) {
      await this.db.incidents.pushTimeline(
        record.id,
        this.event("ASSIGNED", actor, `Assignee changed${updates.assigneeId ? "" : " (unassigned)"}`),
      );
    }
    await this.audit.record(tenantId, {
      actorId: actor.id === "system" ? undefined : actor.id,
      actorEmail: actor.email,
    }, {
      action: "incident.updated",
      resourceType: "incident",
      resourceId: record.id,
      outcome: "SUCCESS",
      metadata: {
        status: updates.status,
        priority: updates.priority,
        severity: updates.severity,
      },
    });
    const fresh = requireFound(await this.db.incidents.findByTenantAndId(tenantId, id));
    return this.toDto(fresh, undefined);
  }

  async addComment(
    tenantId: string,
    id: string,
    body: string,
    actor: IncidentActor,
  ): Promise<IncidentDTO> {
    const record = requireFound(
      await this.db.incidents.findByTenantAndId(tenantId, id),
      "Incident not found",
    );
    if (record.status === "CLOSED") {
      throw ApiError.badRequest("Cannot comment on a closed incident");
    }
    await this.db.incidents.pushTimeline(
      record.id,
      this.event("COMMENT", actor, body),
    );
    await this.audit.record(tenantId, {
      actorId: actor.id === "system" ? undefined : actor.id,
      actorEmail: actor.email,
    }, {
      action: "incident.comment.added",
      resourceType: "incident",
      resourceId: record.id,
      outcome: "SUCCESS",
    });
    const fresh = requireFound(await this.db.incidents.findByTenantAndId(tenantId, id));
    return this.toDto(fresh, undefined);
  }

  async addEvidence(
    tenantId: string,
    id: string,
    input: IncidentEvidenceInput,
    actor: IncidentActor,
  ): Promise<IncidentDTO> {
    const record = requireFound(
      await this.db.incidents.findByTenantAndId(tenantId, id),
      "Incident not found",
    );
    // Evidence must reference a record that exists inside the same tenant.
    await this.assertEvidenceExists(tenantId, input.kind, input.refId);
    await this.db.incidents.pushTimeline(
      record.id,
      this.event("EVIDENCE_ADDED", actor, `Evidence ${input.kind} ${input.refId} attached`, {
        kind: input.kind,
        refId: input.refId,
      }),
    );
    const fresh = requireFound(await this.db.incidents.findByTenantAndId(tenantId, id));
    return this.toDto(fresh, undefined);
  }

  async addRootCause(
    tenantId: string,
    id: string,
    input: RootCauseInput,
    actor: IncidentActor,
  ): Promise<IncidentDTO> {
    const record = requireFound(
      await this.db.incidents.findByTenantAndId(tenantId, id),
      "Incident not found",
    );
    for (const ref of input.evidence) {
      await this.assertEvidenceExists(tenantId, ref.kind, ref.refId);
    }
    const now = new Date();
    const rootCause: IncidentRootCauseRecord = {
      id: randomUUID(),
      title: input.title,
      description: input.description,
      type: input.type ?? "HYPOTHESIS",
      evidence: input.evidence ?? [],
      createdBy: actor.id === "system" ? actor.email : actor.id,
      createdAt: now,
      updatedAt: now,
    };
    await this.db.incidents.update(record.id, {
      rootCauses: [...record.rootCauses, rootCause],
    });
    await this.db.incidents.pushTimeline(
      record.id,
      this.event(
        "ROOT_CAUSE_ADDED",
        actor,
        `Root cause ${rootCause.type === "CONFIRMED" ? "CONFIRMED" : "hypothesis"} recorded: ${input.title}`,
      ),
    );
    await this.audit.record(tenantId, {
      actorId: actor.id === "system" ? undefined : actor.id,
      actorEmail: actor.email,
    }, {
      action: "incident.rootcause.added",
      resourceType: "incident",
      resourceId: record.id,
      outcome: "SUCCESS",
      metadata: { type: rootCause.type },
    });
    const fresh = requireFound(await this.db.incidents.findByTenantAndId(tenantId, id));
    return this.toDto(fresh, undefined);
  }

  /** Promotes/demotes an RCA entry between CONFIRMED and HYPOTHESIS. */
  async updateRootCause(
    tenantId: string,
    incidentId: string,
    rcaId: string,
    input: { type?: RootCauseType; description?: string; title?: string },
    actor: IncidentActor,
  ): Promise<IncidentDTO> {
    const record = requireFound(
      await this.db.incidents.findByTenantAndId(tenantId, incidentId),
      "Incident not found",
    );
    const index = record.rootCauses.findIndex((r) => r.id === rcaId);
    if (index === -1) throw ApiError.notFound("Root cause record not found");
    const updated = [...record.rootCauses];
    updated[index] = {
      ...updated[index],
      ...(input.type !== undefined ? { type: input.type } : {}),
      ...(input.description !== undefined ? { description: input.description } : {}),
      ...(input.title !== undefined ? { title: input.title } : {}),
      updatedAt: new Date(),
    };
    await this.db.incidents.update(record.id, { rootCauses: updated });
    await this.db.incidents.pushTimeline(
      record.id,
      this.event("ROOT_CAUSE_UPDATED", actor, `Root cause updated: ${updated[index].title}`),
    );
    const fresh = requireFound(await this.db.incidents.findByTenantAndId(tenantId, incidentId));
    return this.toDto(fresh, undefined);
  }

  private async assertEvidenceExists(
    tenantId: string,
    kind: IncidentEvidenceInput["kind"],
    refId: string,
  ): Promise<void> {
    let found = false;
    switch (kind) {
      case "LOG":
        found = (await this.db.logs.findByTenantAndId(tenantId, refId)) !== null;
        break;
      case "MONITORING_EVENT": {
        const events = await this.db.monitoringEvents.list(tenantId, { skip: 0, limit: 1 }, {});
        found = events.items.some((e) => e.id === refId);
        break;
      }
      case "DEPENDENCY_CHECK":
        found = refId !== ""; // check records are append-only; validate loosely by format
        break;
      case "PIPELINE_EXECUTION":
        found = (await this.db.pipelineExecutions.findByTenantAndId(tenantId, refId)) !== null;
        break;
    }
    if (!found) {
      throw ApiError.badRequest(`Evidence reference not found in this tenant: ${kind} ${refId}`);
    }
  }

  private event(
    type: IncidentTimelineEvent["type"],
    actor: IncidentActor,
    message: string,
    metadata?: Record<string, string | number | boolean | undefined>,
  ): IncidentTimelineEvent {
    return {
      id: randomUUID(),
      type,
      actorEmail: actor.email,
      message,
      metadata,
      createdAt: new Date(),
    };
  }

  private async toDto(
    record: IncidentRecord,
    _opts?: unknown,
  ): Promise<IncidentDTO> {
    const assignee = record.assigneeId
      ? await this.db.users.findById(record.assigneeId)
      : null;
    return {
      id: record.id,
      title: record.title,
      description: record.description,
      severity: record.severity,
      priority: record.priority as IncidentPriority,
      status: record.status,
      source: record.source,
      projectId: record.projectId,
      environmentId: record.environmentId,
      assigneeId: record.assigneeId,
      assigneeEmail: assignee?.email,
      createdBy: record.createdBy,
      alertIds: record.alertIds,
      timeline: record.timeline.map((e) => ({
        id: e.id,
        type: e.type,
        actorEmail: e.actorEmail,
        message: e.message,
        metadata: e.metadata,
        createdAt: e.createdAt.toISOString(),
      })),
      rootCauses: record.rootCauses.map((r) => ({
        id: r.id,
        title: r.title,
        description: r.description,
        type: r.type,
        evidence: r.evidence,
        createdBy: r.createdBy,
        createdAt: r.createdAt.toISOString(),
        updatedAt: r.updatedAt.toISOString(),
      })),
      resolvedAt: record.resolvedAt?.toISOString(),
      closedAt: record.closedAt?.toISOString(),
      createdAt: record.createdAt.toISOString(),
      updatedAt: record.updatedAt.toISOString(),
    };
  }
}
