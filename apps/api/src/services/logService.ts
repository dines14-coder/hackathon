import {
  ListResponse,
  LogEntryDTO,
  LogSeverity,
  logIngestSchema,
} from "@premortem/shared";
import { z } from "zod";
import { ApiError, requireFound } from "../errors";
import { Db, ListOptions, LogEntryRecord } from "../repos";
import { redactStructured, redactText } from "../utils/redaction";

export type LogIngestInput = z.infer<typeof logIngestSchema>;

export interface LogSearchFilters {
  projectId?: string;
  environmentId?: string;
  service?: string;
  severity?: LogSeverity;
  from?: Date;
  to?: Date;
  requestId?: string;
  correlationId?: string;
  q?: string;
}

/**
 * Centralized log ingestion and search (Phase 6 Module 2). Every entry is
 * bound to the caller's tenant and a project that exists inside that tenant;
 * timestamps come from the producer or default to ingestion time. Sensitive
 * content is redacted BEFORE persistence — the stored record is the redacted
 * one. Retention is enforced through a TTL boundary computed at ingestion.
 */
export class LogService {
  constructor(
    private readonly db: Db,
    private readonly retentionDays: number,
  ) {}

  /**
   * Ingests a batch of structured logs. Validates project membership inside
   * the tenant (unknown project ⇒ 400, cross-tenant ⇒ 400), redacts each
   * message and structured field, and stores the batch atomically.
   */
  async ingest(
    tenantId: string,
    input: LogIngestInput,
  ): Promise<{ ingested: number; redacted: number }> {
    const records: Omit<LogEntryRecord, "id" | "createdAt">[] = [];
    let redactedCount = 0;
    for (const entry of input.logs) {
      const project = await this.db.projects.findByTenantAndId(
        tenantId,
        entry.projectId,
      );
      if (!project) {
        throw ApiError.badRequest(
          `Unknown project: ${entry.projectId}`,
        );
      }
      const messageResult = redactText(entry.message);
      let fields: Record<string, unknown> | undefined;
      let fieldsRedacted = false;
      if (entry.fields !== undefined) {
        const fieldResult = redactStructured(entry.fields);
        fields = fieldResult.value as Record<string, unknown>;
        fieldsRedacted = fieldResult.redacted;
        if (fieldsRedacted) redactedCount += 1;
      }
      if (messageResult.redacted) redactedCount += 1;
      const timestamp = entry.timestamp ?? new Date();
      records.push({
        tenantId,
        projectId: project.id,
        environmentId: entry.environmentId,
        service: entry.service,
        severity: entry.severity,
        message: messageResult.value,
        fields,
        requestId: entry.requestId,
        correlationId: entry.correlationId,
        source: input.source,
        redacted: messageResult.redacted || fieldsRedacted,
        timestamp,
        expiresAt: new Date(timestamp.getTime() + this.retentionDays * 86_400_000),
      });
    }
    await this.db.logs.insertMany(records);
    return { ingested: records.length, redacted: redactedCount };
  }

  async search(
    tenantId: string,
    opts: ListOptions,
    filters: LogSearchFilters,
  ): Promise<ListResponse<LogEntryDTO>> {
    const result = await this.db.logs.search(tenantId, opts, filters);
    return {
      items: result.items.map(toLogDto),
      page: Math.floor(opts.skip / opts.limit) + 1,
      pageSize: opts.limit,
      total: result.total,
    };
  }

  async get(tenantId: string, id: string): Promise<LogEntryDTO> {
    const entry = requireFound(
      await this.db.logs.findByTenantAndId(tenantId, id),
      "Log entry not found",
    );
    return toLogDto(entry);
  }

  /** Request-centric view: every entry sharing a requestId, oldest first. */
  async byRequestId(tenantId: string, requestId: string): Promise<LogEntryDTO[]> {
    const entries = await this.db.logs.listByRequestId(tenantId, requestId);
    return entries.map(toLogDto);
  }
}

export function toLogDto(record: LogEntryRecord): LogEntryDTO {
  return {
    id: record.id,
    projectId: record.projectId,
    environmentId: record.environmentId,
    service: record.service,
    severity: record.severity,
    message: record.message,
    fields: record.fields,
    requestId: record.requestId,
    correlationId: record.correlationId,
    source: record.source,
    redacted: record.redacted,
    timestamp: record.timestamp.toISOString(),
  };
}
