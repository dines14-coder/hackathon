import {
  CreateProjectInput,
  ListResponse,
  ProjectDTO,
  ProjectStatus,
  UpdateProjectInput,
} from "@premortem/shared";
import { ApiError, requireFound } from "../errors";
import { Db, ListOptions, ProjectRecord } from "../repos";
import { omitUndefined } from "../utils/omitUndefined";
import { AuditService } from "./auditService";

export interface ProjectActor {
  id: string;
  email: string;
}

export class ProjectService {
  constructor(
    private readonly db: Db,
    private readonly audit: AuditService,
  ) {}

  async create(
    tenantId: string,
    input: CreateProjectInput,
    actor: ProjectActor,
  ): Promise<ProjectDTO> {
    const existing = await this.db.projects.findByTenantAndCode(
      tenantId,
      input.code,
    );
    if (existing) {
      throw ApiError.conflict(`Project code "${input.code}" already exists`);
    }
    const project = await this.db.projects.create({
      tenantId,
      code: input.code,
      name: input.name,
      description: input.description,
      appType: input.appType,
      department: input.department,
      techStack: input.techStack ?? [],
      repositoryUrl: input.repositoryUrl,
      ownerId: input.ownerId,
      technicalOwnerId: input.technicalOwnerId,
      criticality: input.criticality ?? "MEDIUM",
      status: "ACTIVE",
    });
    await this.audit.record(tenantId, {
      actorId: actor.id,
      actorEmail: actor.email,
    }, {
      action: "project.created",
      resourceType: "project",
      resourceId: project.id,
      outcome: "SUCCESS",
      metadata: { code: project.code, name: project.name },
    });
    return this.toDto(project, 0);
  }

  async list(
    tenantId: string,
    opts: ListOptions,
    filters: { q?: string; status?: ProjectStatus },
  ): Promise<ListResponse<ProjectDTO>> {
    const result = await this.db.projects.list(tenantId, opts, filters);
    const items = await Promise.all(
      result.items.map(async (p) =>
        this.toDto(p, await this.db.environments.countByProject(p.id)),
      ),
    );
    return {
      items,
      page: Math.floor(opts.skip / opts.limit) + 1,
      pageSize: opts.limit,
      total: result.total,
    };
  }

  /** Tenant-scoped read: cross-tenant ids resolve to 404 (no existence leak). */
  async get(tenantId: string, id: string): Promise<ProjectDTO> {
    const project = requireFound(
      await this.db.projects.findByTenantAndId(tenantId, id),
    );
    return this.toDto(
      project,
      await this.db.environments.countByProject(project.id),
    );
  }

  async update(
    tenantId: string,
    id: string,
    input: UpdateProjectInput,
    actor: ProjectActor,
  ): Promise<ProjectDTO> {
    const project = requireFound(
      await this.db.projects.findByTenantAndId(tenantId, id),
    );
    await this.db.projects.update(project.id, omitUndefined({
      name: input.name,
      description: input.description,
      appType: input.appType,
      department: input.department,
      techStack: input.techStack,
      repositoryUrl: input.repositoryUrl,
      ownerId: input.ownerId,
      technicalOwnerId: input.technicalOwnerId,
      criticality: input.criticality,
    }));
    await this.audit.record(tenantId, {
      actorId: actor.id,
      actorEmail: actor.email,
    }, {
      action: "project.updated",
      resourceType: "project",
      resourceId: project.id,
      outcome: "SUCCESS",
    });
    return this.get(tenantId, id);
  }

  async setArchived(
    tenantId: string,
    id: string,
    archived: boolean,
    actor: ProjectActor,
  ): Promise<ProjectDTO> {
    const project = requireFound(
      await this.db.projects.findByTenantAndId(tenantId, id),
    );
    await this.db.projects.update(project.id, {
      status: archived ? "ARCHIVED" : "ACTIVE",
    });
    await this.audit.record(tenantId, {
      actorId: actor.id,
      actorEmail: actor.email,
    }, {
      action: archived ? "project.archived" : "project.restored",
      resourceType: "project",
      resourceId: project.id,
      outcome: "SUCCESS",
    });
    return this.get(tenantId, id);
  }

  async remove(tenantId: string, id: string, actor: ProjectActor): Promise<void> {
    const project = requireFound(
      await this.db.projects.findByTenantAndId(tenantId, id),
    );
    if (project.status !== "ARCHIVED") {
      throw ApiError.badRequest("Archive the project before deleting it");
    }
    const envCount = await this.db.environments.countByProject(project.id);
    if (envCount > 0) {
      throw ApiError.badRequest(
        "Delete all environments before deleting the project",
      );
    }
    await this.db.projects.removeById(project.id);
    await this.audit.record(tenantId, {
      actorId: actor.id,
      actorEmail: actor.email,
    }, {
      action: "project.deleted",
      resourceType: "project",
      resourceId: project.id,
      outcome: "SUCCESS",
      metadata: { code: project.code },
    });
  }

  private async toDto(
    project: ProjectRecord,
    environmentCount: number,
  ): Promise<ProjectDTO> {
    const [owner, technicalOwner] = await Promise.all([
      project.ownerId ? this.db.users.findById(project.ownerId) : null,
      project.technicalOwnerId
        ? this.db.users.findById(project.technicalOwnerId)
        : null,
    ]);
    return {
      id: project.id,
      code: project.code,
      name: project.name,
      description: project.description,
      appType: project.appType,
      department: project.department,
      techStack: project.techStack ?? [],
      repositoryUrl: project.repositoryUrl,
      ownerId: project.ownerId,
      ownerName: owner?.name,
      technicalOwnerId: project.technicalOwnerId,
      technicalOwnerName: technicalOwner?.name,
      criticality: project.criticality,
      status: project.status,
      environmentCount,
      createdAt: project.createdAt.toISOString(),
      updatedAt: project.updatedAt.toISOString(),
    };
  }
}
