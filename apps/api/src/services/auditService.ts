import { AuditOutcome, ListResponse, AuditEventDTO } from "@premortem/shared";
import { AuditRecord, Db, ListOptions } from "../repos";

export interface AuditContext {
  actorId?: string;
  actorEmail: string;
  ip?: string;
  userAgent?: string;
}

export class AuditService {
  constructor(private readonly db: Db) {}

  /** Awaitable audit write — services await it so failures surface in tests. */
  async record(
    tenantId: string,
    ctx: AuditContext,
    event: {
      action: string;
      resourceType: string;
      resourceId?: string;
      outcome: AuditOutcome;
      metadata?: Record<string, string | number | boolean | undefined>;
    },
  ): Promise<void> {
    await this.db.auditLogs.create({
      tenantId,
      actorId: ctx.actorId,
      actorEmail: ctx.actorEmail,
      action: event.action,
      resourceType: event.resourceType,
      resourceId: event.resourceId,
      outcome: event.outcome,
      metadata: event.metadata,
      ip: ctx.ip,
      userAgent: ctx.userAgent,
    });
  }

  async list(
    tenantId: string,
    opts: ListOptions,
    filters: {
      action?: string;
      resourceType?: string;
      outcome?: AuditOutcome;
      actorEmail?: string;
      from?: Date;
      to?: Date;
    },
  ): Promise<ListResponse<AuditEventDTO>> {
    const result = await this.db.auditLogs.list(tenantId, opts, filters);
    return {
      items: result.items.map(toAuditDto),
      page: Math.floor(opts.skip / opts.limit) + 1,
      pageSize: opts.limit,
      total: result.total,
    };
  }
}

export function toAuditDto(record: AuditRecord): AuditEventDTO {
  return {
    id: record.id,
    actorEmail: record.actorEmail,
    action: record.action,
    resourceType: record.resourceType,
    resourceId: record.resourceId,
    outcome: record.outcome,
    metadata: record.metadata,
    ip: record.ip,
    createdAt: record.createdAt.toISOString(),
  };
}
