import {
  CreateEnvironmentInput,
  EnvironmentDTO,
  EnvironmentKind,
  ListResponse,
  resolveIsProduction,
  UpdateEnvironmentInput,
} from "@premortem/shared";
import { ApiError, requireFound } from "../errors";
import { Db, EnvironmentRecord, ListOptions } from "../repos";
import { omitUndefined } from "../utils/omitUndefined";
import { AuditService } from "./auditService";

export interface EnvironmentActor {
  id: string;
  email: string;
  role: string;
}

/** Phase-1 simplification of environment-level permission ranks. */
const ROLE_RANK: Record<string, number> = {
  SUPER_ADMIN: 5,
  ORG_ADMIN: 4,
  PROJECT_ADMIN: 3,
  DEVOPS_ENGINEER: 3,
  SECURITY_ENGINEER: 3,
  QA_ENGINEER: 3,
  PROJECT_MANAGER: 2,
  DEVELOPER: 2,
  VIEWER: 1,
};

export class EnvironmentService {
  constructor(
    private readonly db: Db,
    private readonly audit: AuditService,
  ) {}

  async create(
    tenantId: string,
    projectId: string,
    input: CreateEnvironmentInput,
    actor: EnvironmentActor,
  ): Promise<EnvironmentDTO> {
    const project = requireFound(
      await this.db.projects.findByTenantAndId(tenantId, projectId),
      "Project not found",
    );
    const isProduction = resolveIsProduction(input.kind, input.isProduction);
    const env = await this.db.environments.create({
      tenantId,
      projectId: project.id,
      name: input.name,
      kind: input.kind,
      isProduction,
      baseUrl: input.baseUrl,
      description: input.description,
      requireRole: input.requireRole ?? (isProduction ? "DEVOPS_ENGINEER" : undefined),
    });
    await this.audit.record(tenantId, {
      actorId: actor.id,
      actorEmail: actor.email,
    }, {
      action: "environment.created",
      resourceType: "environment",
      resourceId: env.id,
      outcome: "SUCCESS",
      metadata: { project: project.code, kind: env.kind, production: env.isProduction },
    });
    return this.toDto(env, project.name);
  }

  async list(
    tenantId: string,
    opts: ListOptions,
    filters: { projectId?: string; kind?: EnvironmentKind },
    actor: EnvironmentActor,
  ): Promise<ListResponse<EnvironmentDTO>> {
    const result = await this.db.environments.list(tenantId, opts, filters);
    const projectIds = [...new Set(result.items.map((e) => e.projectId))];
    const projects = await Promise.all(
      projectIds.map((id) => this.db.projects.findById(id)),
    );
    const nameById = new Map(
      projects.filter((p) => p !== null).map((p) => [p!.id, p!.name]),
    );
    return {
      items: result.items.map((e) =>
        this.toDto(e, nameById.get(e.projectId) ?? "Unknown project", actor),
      ),
      page: Math.floor(opts.skip / opts.limit) + 1,
      pageSize: opts.limit,
      total: result.total,
    };
  }

  async get(
    tenantId: string,
    id: string,
    actor: EnvironmentActor,
  ): Promise<EnvironmentDTO> {
    const env = requireFound(
      await this.db.environments.findByTenantAndId(tenantId, id),
    );
    const project = await this.db.projects.findById(env.projectId);
    return this.toDto(env, project?.name ?? "Unknown project", actor);
  }

  async update(
    tenantId: string,
    id: string,
    input: UpdateEnvironmentInput,
    actor: EnvironmentActor,
  ): Promise<EnvironmentDTO> {
    const env = requireFound(
      await this.db.environments.findByTenantAndId(tenantId, id),
    );
    const kind = input.kind ?? env.kind;
    const isProduction =
      input.kind !== undefined
        ? resolveIsProduction(kind, input.isProduction)
        : env.isProduction;
    await this.db.environments.update(env.id, omitUndefined({
      name: input.name,
      kind: input.kind,
      isProduction,
      baseUrl: input.baseUrl,
      description: input.description,
      requireRole: input.requireRole,
    }));
    await this.audit.record(tenantId, {
      actorId: actor.id,
      actorEmail: actor.email,
    }, {
      action: "environment.updated",
      resourceType: "environment",
      resourceId: env.id,
      outcome: "SUCCESS",
    });
    return this.get(tenantId, id, actor);
  }

  async remove(
    tenantId: string,
    id: string,
    actor: EnvironmentActor,
  ): Promise<void> {
    const env = requireFound(
      await this.db.environments.findByTenantAndId(tenantId, id),
    );
    if (env.isProduction && !["SUPER_ADMIN", "ORG_ADMIN"].includes(actor.role)) {
      throw ApiError.forbidden(
        "Only organization administrators can delete production environments",
      );
    }
    await this.db.environments.remove(env.id);
    await this.audit.record(tenantId, {
      actorId: actor.id,
      actorEmail: actor.email,
    }, {
      action: "environment.deleted",
      resourceType: "environment",
      resourceId: env.id,
      outcome: "SUCCESS",
      metadata: { kind: env.kind },
    });
  }

  private toDto(
    env: EnvironmentRecord,
    projectName: string,
    actor?: EnvironmentActor,
  ): EnvironmentDTO {
    const canSeeRestricted =
      actor === undefined ||
      env.requireRole === undefined ||
      (ROLE_RANK[actor.role] ?? 0) >= (ROLE_RANK[env.requireRole] ?? 0);
    return {
      id: env.id,
      projectId: env.projectId,
      projectName,
      name: env.name,
      kind: env.kind,
      isProduction: env.isProduction,
      baseUrl: canSeeRestricted ? env.baseUrl : undefined,
      description: canSeeRestricted ? env.description : undefined,
      requireRole: env.requireRole,
      createdAt: env.createdAt.toISOString(),
      updatedAt: env.updatedAt.toISOString(),
    };
  }
}
