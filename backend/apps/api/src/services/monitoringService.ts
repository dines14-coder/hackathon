import {
  DeploymentStatusDTO,
  ExecutionStatus,
  HealthStatus,
  ListResponse,
  MonitoringEventDTO,
  MonitoringMetric,
  monitoringIngestSchema,
  ServiceHealthDTO,
  WorkflowExecutionDTO,
} from "@premortem/shared";
import { z } from "zod";
import { ApiError, requireFound } from "../errors";
import {
  Db,
  ListOptions,
  MonitoringEventRecord,
  PipelineExecutionRecord,
} from "../repos";

export type MonitoringIngestInput = z.infer<typeof monitoringIngestSchema>;

export interface MonitoringHistoryFilters {
  projectId?: string;
  environmentId?: string;
  service?: string;
  metric?: MonitoringMetric;
  from?: Date;
  to?: Date;
}

export interface HealthFilters {
  projectId?: string;
  environmentId?: string;
  service?: string;
  status?: HealthStatus;
}

const DEGRADED_CONSECUTIVE = 3;

/**
 * Application monitoring (Phase 6 Modules 1 & 5). Ingestion is real-data
 * only: every sample must reference a project inside the caller's tenant.
 * Ingested samples update a per-service health snapshot so "current service
 * health" is an O(1) read for consumers (Phase 4 risk intelligence, Phase 7
 * copilot) while the full history stays queryable for investigation.
 */
export class MonitoringService {
  constructor(
    private readonly db: Db,
    private readonly retentionDays: number,
  ) {}

  async ingest(
    tenantId: string,
    input: MonitoringIngestInput,
  ): Promise<{ ingested: number }> {
    const records: Omit<MonitoringEventRecord, "id" | "createdAt">[] = [];
    for (const event of input.events) {
      const project = await this.db.projects.findByTenantAndId(
        tenantId,
        event.projectId,
      );
      if (!project) {
        throw ApiError.badRequest(`Unknown project: ${event.projectId}`);
      }
      const occurredAt = event.occurredAt ?? new Date();
      records.push({
        tenantId,
        projectId: project.id,
        environmentId: event.environmentId,
        service: event.service,
        metric: event.metric,
        value: event.value,
        unit: event.unit,
        tags: event.tags,
        source: input.source,
        occurredAt,
        expiresAt: new Date(occurredAt.getTime() + this.retentionDays * 86_400_000),
      });
    }
    await this.db.monitoringEvents.insertMany(records);
    for (const event of input.events) {
      await this.updateSnapshot(tenantId, event.projectId, event.environmentId, event.service);
    }
    return { ingested: records.length };
  }

  /** Current health of services, derived from ingested samples. */
  async currentHealth(
    tenantId: string,
    filters: HealthFilters,
  ): Promise<ServiceHealthDTO[]> {
    const snapshots = await this.db.serviceSnapshots.list(tenantId, filters);
    return snapshots.map(toServiceHealthDto);
  }

  /** Monitoring history (paginated, filterable). */
  async history(
    tenantId: string,
    opts: ListOptions,
    filters: MonitoringHistoryFilters,
  ): Promise<ListResponse<MonitoringEventDTO>> {
    const result = await this.db.monitoringEvents.list(tenantId, opts, filters);
    return {
      items: result.items.map(toMonitoringEventDto),
      page: Math.floor(opts.skip / opts.limit) + 1,
      pageSize: opts.limit,
      total: result.total,
    };
  }

  /** Service-scoped detail: snapshot plus recent samples. */
  async serviceDetail(
    tenantId: string,
    service: string,
    opts: ListOptions,
  ): Promise<{ health: ServiceHealthDTO[]; recent: ListResponse<MonitoringEventDTO> }> {
    const health = await this.currentHealth(tenantId, { service });
    const recent = await this.history(tenantId, opts, { service });
    return { health, recent };
  }

  // -------------------------------------------------------------------------
  // Module 5 — read-only workflow observability (existing pipeline data only)
  // -------------------------------------------------------------------------

  async workflows(
    tenantId: string,
    opts: ListOptions,
    filters: { projectId?: string; status?: ExecutionStatus },
  ): Promise<ListResponse<WorkflowExecutionDTO>> {
    const result = await this.db.pipelineExecutions.listByTenant(tenantId, opts, {
      ...filters,
    });
    const pipelines = await Promise.all(
      [...new Set(result.items.map((e) => e.pipelineId))].map((id) =>
        this.db.pipelines.findByTenantAndId(tenantId, id),
      ),
    );
    const nameById = new Map(
      pipelines.filter((p) => p !== null).map((p) => [p!.id, p!.name]),
    );
    const items = await Promise.all(
      result.items.map((execution) =>
        this.toWorkflowDto(tenantId, execution, nameById.get(execution.pipelineId) ?? "Unknown pipeline"),
      ),
    );
    return {
      items,
      page: Math.floor(opts.skip / opts.limit) + 1,
      pageSize: opts.limit,
      total: result.total,
    };
  }

  async workflowDetail(
    tenantId: string,
    executionId: string,
  ): Promise<WorkflowExecutionDTO> {
    const execution = requireFound(
      await this.db.pipelineExecutions.findByTenantAndId(tenantId, executionId),
      "Execution not found",
    );
    const pipeline = await this.db.pipelines.findByTenantAndId(
      tenantId,
      execution.pipelineId,
    );
    return this.toWorkflowDto(tenantId, execution, pipeline?.name ?? "Unknown pipeline");
  }

  /**
   * Deployment observability: Phase 5 deployment events do not exist yet, so
   * this integration is reported as unavailable instead of inventing data.
   */
  deploymentStatus(): DeploymentStatusDTO {
    return {
      available: false,
      reason:
        "Phase 5 deployment events are not implemented yet — no deployment data source is connected.",
    };
  }

  // -------------------------------------------------------------------------
  // Snapshot maintenance
  // -------------------------------------------------------------------------

  private async updateSnapshot(
    tenantId: string,
    projectId: string,
    environmentId: string | undefined,
    service: string,
  ): Promise<void> {
    const since = new Date(Date.now() - 15 * 60_000);
    const recent = await this.db.monitoringEvents.list(tenantId, { skip: 0, limit: 30 }, {
      projectId,
      environmentId,
      service,
      from: since,
    });
    const recentItems = recent.items;
    const health = recentItems.filter((e) => e.metric === "healthcheck");
    const responseTimes = recentItems
      .filter((e) => e.metric === "responseTimeMs")
      .map((e) => e.value)
      .sort((a, b) => a - b);
    const availabilities = recentItems
      .filter((e) => e.metric === "availability")
      .map((e) => e.value);
    const errorSamples = recentItems.filter((e) => e.metric === "errorRate");

    let status: HealthStatus = "UNKNOWN";
    if (health.length > 0) {
      const downs = health.filter((e) => e.value === 0).length;
      status = downs === 0 ? "UP" : downs >= DEGRADED_CONSECUTIVE ? "DOWN" : "DEGRADED";
    } else if (availabilities.length > 0) {
      const avg = availabilities.reduce((a, b) => a + b, 0) / availabilities.length;
      status = avg >= 99.9 ? "UP" : avg >= 95 ? "DEGRADED" : "DOWN";
    }
    const lastEventAt = recentItems.length
      ? recentItems.reduce((max, e) => (e.occurredAt > max ? e.occurredAt : max), recentItems[0].occurredAt)
      : new Date();
    const p50 = responseTimes.length
      ? responseTimes[Math.floor((responseTimes.length - 1) / 2)]
      : undefined;
    const errorRate = errorSamples.length
      ? errorSamples.reduce((a, b) => a + b.value, 0) / errorSamples.length
      : undefined;

    await this.db.serviceSnapshots.upsert({
      tenantId,
      projectId,
      environmentId,
      service,
      status,
      availabilityPercent:
        availabilities.length > 0
          ? availabilities.reduce((a, b) => a + b, 0) / availabilities.length
          : undefined,
      errorRate,
      responseTimeP50Ms: p50,
      lastEventAt,
    });
  }

  private async toWorkflowDto(
    tenantId: string,
    execution: PipelineExecutionRecord,
    pipelineName: string,
  ): Promise<WorkflowExecutionDTO> {
    const logSearch = await this.db.logs.search(tenantId, { skip: 0, limit: 1 }, {
      correlationId: execution.id,
    });
    const stageDetails = execution.stageDetails ?? [];
    return {
      id: execution.id,
      pipelineId: execution.pipelineId,
      pipelineName,
      pipelineVersion: execution.pipelineVersion,
      status: execution.status,
      trigger: execution.trigger,
      commitSha: execution.commitSha,
      branch: execution.branch,
      environmentId: execution.environmentId,
      stages: stageDetails.map((stage) => ({
        stageId: stage.stageId,
        name: stage.name,
        type: stage.type,
        status: stage.status,
        attempts: stage.attempts,
        error: stage.error,
        startedAt: stage.startedAt?.toISOString(),
        endedAt: stage.endedAt?.toISOString(),
        durationMs:
          stage.startedAt && stage.endedAt
            ? stage.endedAt.getTime() - stage.startedAt.getTime()
            : undefined,
      })),
      error: execution.error,
      startedAt: execution.startedAt?.toISOString(),
      endedAt: execution.endedAt?.toISOString(),
      durationMs:
        execution.startedAt && execution.endedAt
          ? execution.endedAt.getTime() - execution.startedAt.getTime()
          : undefined,
      logCount: logSearch.total,
      createdAt: execution.createdAt.toISOString(),
    };
  }
}

export function toMonitoringEventDto(record: MonitoringEventRecord): MonitoringEventDTO {
  return {
    id: record.id,
    tenantId: record.tenantId,
    projectId: record.projectId,
    environmentId: record.environmentId,
    service: record.service,
    metric: record.metric,
    value: record.value,
    unit: record.unit,
    tags: record.tags,
    source: record.source,
    occurredAt: record.occurredAt.toISOString(),
  };
}

export function toServiceHealthDto(
  snapshot: import("../repos").ServiceSnapshotRecord,
): ServiceHealthDTO {
  return {
    id: snapshot.id,
    projectId: snapshot.projectId,
    environmentId: snapshot.environmentId,
    service: snapshot.service,
    status: snapshot.status,
    availabilityPercent: snapshot.availabilityPercent,
    errorRate: snapshot.errorRate,
    responseTimeP50Ms: snapshot.responseTimeP50Ms,
    lastEventAt: snapshot.lastEventAt.toISOString(),
  };
}
