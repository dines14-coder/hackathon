import {
  AvailableProvider,
  CreatePipelineInput,
  ListResponse,
  PipelineDTO,
  PipelineDefinitionDTO,
  PipelineValidationIssue,
  PipelineVersionDTO,
  UpdatePipelineInput,
  validatePipelineDefinition,
} from "@premortem/shared";
import { ApiError, requireFound } from "../errors";
import { Db, ListOptions, PipelineRecord } from "../repos";
import { AuditService } from "./auditService";

export interface PipelineActor {
  id: string;
  email: string;
  role: string;
}

/**
 * Pipeline service (Phase 2, spec Task 4). Owns pipeline CRUD, the
 * draft/published lifecycle, immutable version snapshots and publish-time
 * validation against the tenant's real integrations. No stage type can be
 * published unless a real execution backend exists (STAGE_AVAILABILITY).
 */
export class PipelineService {
  constructor(
    private readonly db: Db,
    private readonly audit: AuditService,
  ) {}

  async create(
    tenantId: string,
    input: CreatePipelineInput,
    actor: PipelineActor,
  ): Promise<PipelineDTO> {
    const record = await this.db.pipelines.create({
      tenantId,
      name: input.name,
      description: input.description,
      projectId: input.projectId,
      environmentId: input.environmentId,
      status: "DRAFT",
      version: 0,
      definition: input.definition,
      triggers: input.triggers,
      createdBy: actor.id,
    });
    await this.audit.record(
      tenantId,
      { actorId: actor.id, actorEmail: actor.email },
      {
        action: "pipeline.created",
        resourceType: "pipeline",
        resourceId: record.id,
        outcome: "SUCCESS",
        metadata: { name: record.name, stages: record.definition.stages.length },
      },
    );
    return this.toDto(record);
  }

  async list(
    tenantId: string,
    opts: ListOptions,
    filters: { q?: string; status?: PipelineRecord["status"]; projectId?: string },
    actor: PipelineActor,
  ): Promise<ListResponse<PipelineDTO>> {
    const result = await this.db.pipelines.list(tenantId, opts, filters);
    return {
      items: result.items.map((r) => this.toDto(r)),
      page: Math.floor(opts.skip / opts.limit) + 1,
      pageSize: opts.limit,
      total: result.total,
    };
  }

  async get(tenantId: string, id: string, actor: PipelineActor): Promise<PipelineDTO> {
    const record = requireFound(
      await this.db.pipelines.findByTenantAndId(tenantId, id),
      "Pipeline not found",
    );
    return this.toDto(record);
  }

  async update(
    tenantId: string,
    id: string,
    input: UpdatePipelineInput,
    actor: PipelineActor,
  ): Promise<PipelineDTO> {
    const record = requireFound(
      await this.db.pipelines.findByTenantAndId(tenantId, id),
      "Pipeline not found",
    );
    if (record.status === "ARCHIVED") {
      throw ApiError.conflict("Archived pipelines cannot be edited");
    }
    const patch: Parameters<typeof this.db.pipelines.update>[1] = {};
    if (input.name !== undefined) patch.name = input.name;
    if (input.description !== undefined) patch.description = input.description;
    if (input.projectId !== undefined) patch.projectId = input.projectId;
    if (input.environmentId !== undefined) patch.environmentId = input.environmentId;
    if (input.triggers !== undefined) patch.triggers = input.triggers;
    if (input.definition !== undefined) {
      patch.definition = input.definition;
      // Editing a published pipeline produces unpublished changes (new draft).
      if (record.status === "PUBLISHED") {
        patch.status = "DRAFT";
      }
    }
    await this.db.pipelines.update(record.id, patch);
    await this.audit.record(
      tenantId,
      { actorId: actor.id, actorEmail: actor.email },
      {
        action: "pipeline.updated",
        resourceType: "pipeline",
        resourceId: record.id,
        outcome: "SUCCESS",
        metadata: {
          definitionChanged: input.definition !== undefined,
          nameChanged: input.name !== undefined,
        },
      },
    );
    return this.get(tenantId, id, actor);
  }

  /**
   * Validates the definition against the tenant's real integrations and, when
   * clean, publishes it as an immutable versioned snapshot. Validation issues
   * are returned in a 400 — publishing never silently skips invalid stages.
   */
  async publish(tenantId: string, id: string, actor: PipelineActor): Promise<PipelineDTO> {
    const record = requireFound(
      await this.db.pipelines.findByTenantAndId(tenantId, id),
      "Pipeline not found",
    );
    if (record.status === "ARCHIVED") {
      throw ApiError.conflict("Archived pipelines cannot be published");
    }
    const providers = await this.availableProviders(tenantId);
    const issues = validatePipelineDefinition(record.definition, providers);
    if (issues.length > 0) {
      throw ApiError.badRequest("Pipeline definition is invalid", { issues });
    }

    const version = record.version + 1;
    await this.db.pipelines.update(record.id, { status: "PUBLISHED", version });
    await this.db.pipelineVersions.create({
      tenantId,
      pipelineId: record.id,
      version,
      definition: record.definition,
      publishedBy: actor.id,
    });
    await this.audit.record(
      tenantId,
      { actorId: actor.id, actorEmail: actor.email },
      {
        action: "pipeline.published",
        resourceType: "pipeline",
        resourceId: record.id,
        outcome: "SUCCESS",
        metadata: { version, stages: record.definition.stages.length },
      },
    );
    return this.get(tenantId, id, actor);
  }

  /** Builder preview: structural validation without provider checks. */
  validate(definition: PipelineDefinitionDTO): PipelineValidationIssue[] {
    return validatePipelineDefinition(definition);
  }

  async duplicate(tenantId: string, id: string, actor: PipelineActor): Promise<PipelineDTO> {
    const record = requireFound(
      await this.db.pipelines.findByTenantAndId(tenantId, id),
      "Pipeline not found",
    );
    const copy = await this.db.pipelines.create({
      tenantId,
      name: `${record.name} (copy)`,
      description: record.description,
      projectId: record.projectId,
      environmentId: record.environmentId,
      status: "DRAFT",
      version: 0,
      definition: structuredClone(record.definition),
      triggers: structuredClone(record.triggers),
      createdBy: actor.id,
    });
    await this.audit.record(
      tenantId,
      { actorId: actor.id, actorEmail: actor.email },
      {
        action: "pipeline.duplicated",
        resourceType: "pipeline",
        resourceId: copy.id,
        outcome: "SUCCESS",
        metadata: { sourceId: record.id },
      },
    );
    return this.toDto(copy);
  }

  async archive(tenantId: string, id: string, actor: PipelineActor): Promise<PipelineDTO> {
    const record = requireFound(
      await this.db.pipelines.findByTenantAndId(tenantId, id),
      "Pipeline not found",
    );
    await this.db.pipelines.update(record.id, { status: "ARCHIVED" });
    await this.audit.record(
      tenantId,
      { actorId: actor.id, actorEmail: actor.email },
      {
        action: "pipeline.archived",
        resourceType: "pipeline",
        resourceId: record.id,
        outcome: "SUCCESS",
      },
    );
    return this.get(tenantId, id, actor);
  }

  async remove(tenantId: string, id: string, actor: PipelineActor): Promise<void> {
    const record = requireFound(
      await this.db.pipelines.findByTenantAndId(tenantId, id),
      "Pipeline not found",
    );
    await this.db.pipelines.remove(record.id);
    await this.audit.record(
      tenantId,
      { actorId: actor.id, actorEmail: actor.email },
      {
        action: "pipeline.deleted",
        resourceType: "pipeline",
        resourceId: record.id,
        outcome: "SUCCESS",
        metadata: { name: record.name },
      },
    );
  }

  async history(
    tenantId: string,
    id: string,
    opts: ListOptions,
    actor: PipelineActor,
  ): Promise<ListResponse<PipelineVersionDTO>> {
    const record = requireFound(
      await this.db.pipelines.findByTenantAndId(tenantId, id),
      "Pipeline not found",
    );
    const result = await this.db.pipelineVersions.listByPipeline(record.id, opts);
    return {
      items: result.items.map((v) => ({
        version: v.version,
        definition: v.definition,
        publishedBy: v.publishedBy,
        publishedAt: v.createdAt.toISOString(),
      })),
      page: Math.floor(opts.skip / opts.limit) + 1,
      pageSize: opts.limit,
      total: result.total,
    };
  }

  /** Tenant's integrations as provider candidates for publish validation. */
  private async availableProviders(tenantId: string): Promise<AvailableProvider[]> {
    const integrations = await this.db.integrations.list(tenantId, { skip: 0, limit: 1000 }, {});
    return integrations.items.map((r) => ({
      connectorId: r.connectorId,
      category: r.category,
      enabled: r.enabled,
    }));
  }

  private toDto(record: PipelineRecord): PipelineDTO {
    return {
      id: record.id,
      tenantId: record.tenantId,
      name: record.name,
      description: record.description,
      projectId: record.projectId,
      environmentId: record.environmentId,
      status: record.status,
      version: record.version,
      definition: record.definition,
      triggers: record.triggers,
      createdBy: record.createdBy,
      createdAt: record.createdAt.toISOString(),
      updatedAt: record.updatedAt.toISOString(),
    };
  }
}
