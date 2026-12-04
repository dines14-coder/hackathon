import {
  BusinessCriticality,
  EngagementStatus,
  ProductStatus,
  SecurityEngagementCreateInput,
  SecurityEngagementDTO,
  SecurityEngagementQueryInput,
  SecurityEngagementUpdateInput,
  SecurityProductCreateInput,
  SecurityProductDTO,
  SecurityProductQueryInput,
  SecurityProductUpdateInput,
  SecurityReportDTO,
} from "@premortem/shared";
import { ApiError, requireFound } from "../errors";
import {
  Db,
  ListOptions,
  SecurityEngagementRecord,
  SecurityProductRecord,
} from "../repos";
import { AuditService } from "./auditService";

/**
 * Part B — native DefectDojo-like Security Workspace.
 *
 * Products (applications) group engagements, scans and findings; an
 * engagement is a bounded security activity against one product and scans
 * link to it via `engagementId`. All operations are tenant-scoped and
 * audited; roll-up metrics are computed from persisted scans/findings only —
 * nothing is fabricated.
 *
 * Referential integrity rules:
 * - An engagement must reference an ACTIVE product of the same tenant.
 * - An INACTIVE product accepts no new engagements.
 * - A product with engagements cannot be deleted; an engagement with scans
 *   cannot be deleted (backward-compatible: existing records keep working).
 */
const DEFAULT_CRITICALITY: BusinessCriticality = "MEDIUM";

export interface WorkspaceActor {
  id: string;
  email: string;
}

export class SecurityWorkspaceService {
  constructor(
    private readonly db: Db,
    private readonly audit: AuditService,
  ) {}

  /* ------------------------------------------------------------------ */
  /* Products (applications)                                             */
  /* ------------------------------------------------------------------ */

  async createProduct(
    tenantId: string,
    input: SecurityProductCreateInput,
    actor: WorkspaceActor,
  ): Promise<SecurityProductDTO> {
    if (input.projectId) {
      requireFound(
        await this.db.projects.findByTenantAndId(tenantId, input.projectId),
        "Project not found",
      );
    }
    const record = await this.db.securityProducts.create({
      tenantId,
      name: input.name,
      description: input.description,
      businessCriticality: input.businessCriticality ?? DEFAULT_CRITICALITY,
      keyContact: input.keyContact,
      productType: input.productType,
      repository: input.repository,
      projectId: input.projectId,
      tags: input.tags ?? [],
      status: "ACTIVE",
    });
    await this.audit.record(
      tenantId,
      { actorId: actor.id, actorEmail: actor.email },
      {
        action: "security.product.created",
        resourceType: "security_product",
        resourceId: record.id,
        outcome: "SUCCESS",
        metadata: { name: record.name, repository: record.repository },
      },
    );
    return this.toProductDto(record, 0, 0);
  }

  async getProduct(tenantId: string, productId: string): Promise<SecurityProductDTO> {
    const record = requireFound(
      await this.db.securityProducts.findByTenantAndId(tenantId, productId),
      "Security product not found",
    );
    return this.toProductDto(
      record,
      record.repository
        ? await this.db.securityFindings.countOpenByProduct(tenantId, [record.repository])
        : 0,
      await this.db.securityEngagements.countByProduct(tenantId, record.id),
    );
  }

  async listProducts(
    tenantId: string,
    opts: ListOptions,
    filters: SecurityProductQueryInput,
  ): Promise<{ items: SecurityProductDTO[]; page: number; pageSize: number; total: number }> {
    const result = await this.db.securityProducts.list(tenantId, opts, {
      q: filters.q,
      status: filters.status,
    });
    // Roll-ups are per-page N+1; page size is bounded by the pagination
    // schema so this stays within a handful of queries.
    const items = await Promise.all(
      result.items.map(async (record) =>
        this.toProductDto(
          record,
          record.repository
            ? await this.db.securityFindings.countOpenByProduct(tenantId, [
                record.repository,
              ])
            : 0,
          await this.db.securityEngagements.countByProduct(tenantId, record.id),
        ),
      ),
    );
    return {
      items,
      page: Math.floor(opts.skip / opts.limit) + 1,
      pageSize: opts.limit,
      total: result.total,
    };
  }

  async updateProduct(
    tenantId: string,
    productId: string,
    input: SecurityProductUpdateInput,
    actor: WorkspaceActor,
  ): Promise<SecurityProductDTO> {
    requireFound(
      await this.db.securityProducts.findByTenantAndId(tenantId, productId),
      "Security product not found",
    );
    if (input.projectId) {
      requireFound(
        await this.db.projects.findByTenantAndId(tenantId, input.projectId),
        "Project not found",
      );
    }
    await this.db.securityProducts.update(productId, {
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.description !== undefined ? { description: input.description } : {}),
      ...(input.businessCriticality !== undefined
        ? { businessCriticality: input.businessCriticality }
        : {}),
      ...(input.keyContact !== undefined ? { keyContact: input.keyContact } : {}),
      ...(input.productType !== undefined ? { productType: input.productType } : {}),
      ...(input.repository !== undefined ? { repository: input.repository } : {}),
      ...(input.projectId !== undefined ? { projectId: input.projectId } : {}),
      ...(input.tags !== undefined ? { tags: input.tags } : {}),
      ...(input.status !== undefined ? { status: input.status } : {}),
    });
    await this.audit.record(
      tenantId,
      { actorId: actor.id, actorEmail: actor.email },
      {
        action: "security.product.updated",
        resourceType: "security_product",
        resourceId: productId,
        outcome: "SUCCESS",
      },
    );
    return this.getProduct(tenantId, productId);
  }

  async deleteProduct(
    tenantId: string,
    productId: string,
    actor: WorkspaceActor,
  ): Promise<void> {
    requireFound(
      await this.db.securityProducts.findByTenantAndId(tenantId, productId),
      "Security product not found",
    );
    const engagementCount = await this.db.securityEngagements.countByProduct(
      tenantId,
      productId,
    );
    if (engagementCount > 0) {
      throw ApiError.badRequest(
        `Product has ${engagementCount} engagement(s); delete the engagements first`,
      );
    }
    await this.db.securityProducts.remove(productId);
    await this.audit.record(
      tenantId,
      { actorId: actor.id, actorEmail: actor.email },
      {
        action: "security.product.deleted",
        resourceType: "security_product",
        resourceId: productId,
        outcome: "SUCCESS",
      },
    );
  }

  /* ------------------------------------------------------------------ */
  /* Engagements                                                         */
  /* ------------------------------------------------------------------ */

  async createEngagement(
    tenantId: string,
    input: SecurityEngagementCreateInput,
    actor: WorkspaceActor,
  ): Promise<SecurityEngagementDTO> {
    const product = requireFound(
      await this.db.securityProducts.findByTenantAndId(tenantId, input.productId),
      "Security product not found",
    );
    if (product.status !== "ACTIVE") {
      throw ApiError.badRequest("Inactive products cannot receive new engagements");
    }
    await this.validateLead(tenantId, input.leadUserId);
    this.validateDates(input.startDate, input.endDate);
    const record = await this.db.securityEngagements.create({
      tenantId,
      productId: product.id,
      name: input.name,
      description: input.description,
      leadUserId: input.leadUserId,
      startDate: input.startDate ? new Date(`${input.startDate}T00:00:00.000Z`) : undefined,
      endDate: input.endDate ? new Date(`${input.endDate}T00:00:00.000Z`) : undefined,
      repository: input.repository ?? product.repository,
      branch: input.branch,
      status: "PLANNED",
    });
    await this.audit.record(
      tenantId,
      { actorId: actor.id, actorEmail: actor.email },
      {
        action: "security.engagement.created",
        resourceType: "security_engagement",
        resourceId: record.id,
        outcome: "SUCCESS",
        metadata: { productId: record.productId, name: record.name },
      },
    );
    return this.toEngagementDto(record, 0, 0);
  }

  async getEngagement(tenantId: string, engagementId: string): Promise<SecurityEngagementDTO> {
    const record = requireFound(
      await this.db.securityEngagements.findByTenantAndId(tenantId, engagementId),
      "Security engagement not found",
    );
    return this.toEngagementDto(
      record,
      await this.db.securityScans.countByEngagement(tenantId, record.id),
      await this.db.securityFindings.countOpenByEngagement(tenantId, record.id),
    );
  }

  async listEngagements(
    tenantId: string,
    opts: ListOptions,
    filters: SecurityEngagementQueryInput,
  ): Promise<{ items: SecurityEngagementDTO[]; page: number; pageSize: number; total: number }> {
    const result = await this.db.securityEngagements.list(tenantId, opts, {
      productId: filters.productId,
      status: filters.status,
    });
    const items = await Promise.all(
      result.items.map(async (record) =>
        this.toEngagementDto(
          record,
          await this.db.securityScans.countByEngagement(tenantId, record.id),
          await this.db.securityFindings.countOpenByEngagement(tenantId, record.id),
        ),
      ),
    );
    return {
      items,
      page: Math.floor(opts.skip / opts.limit) + 1,
      pageSize: opts.limit,
      total: result.total,
    };
  }

  async updateEngagement(
    tenantId: string,
    engagementId: string,
    input: SecurityEngagementUpdateInput,
    actor: WorkspaceActor,
  ): Promise<SecurityEngagementDTO> {
    const record = requireFound(
      await this.db.securityEngagements.findByTenantAndId(tenantId, engagementId),
      "Security engagement not found",
    );
    if (input.productId && input.productId !== record.productId) {
      const product = requireFound(
        await this.db.securityProducts.findByTenantAndId(tenantId, input.productId),
        "Security product not found",
      );
      if (product.status !== "ACTIVE") {
        throw ApiError.badRequest("Inactive products cannot receive engagements");
      }
    }
    if (input.leadUserId !== undefined) {
      await this.validateLead(tenantId, input.leadUserId);
    }
    const startDate =
      input.startDate !== undefined
        ? input.startDate
        : record.startDate?.toISOString().slice(0, 10);
    const endDate =
      input.endDate !== undefined
        ? input.endDate
        : record.endDate?.toISOString().slice(0, 10);
    this.validateDates(startDate, endDate);
    await this.db.securityEngagements.update(engagementId, {
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.description !== undefined ? { description: input.description } : {}),
      ...(input.leadUserId !== undefined ? { leadUserId: input.leadUserId } : {}),
      ...(input.startDate !== undefined
        ? { startDate: new Date(`${input.startDate}T00:00:00.000Z`) }
        : {}),
      ...(input.endDate !== undefined
        ? { endDate: new Date(`${input.endDate}T00:00:00.000Z`) }
        : {}),
      ...(input.repository !== undefined ? { repository: input.repository } : {}),
      ...(input.branch !== undefined ? { branch: input.branch } : {}),
      ...(input.status !== undefined ? { status: input.status } : {}),
    });
    await this.audit.record(
      tenantId,
      { actorId: actor.id, actorEmail: actor.email },
      {
        action: "security.engagement.updated",
        resourceType: "security_engagement",
        resourceId: engagementId,
        outcome: "SUCCESS",
      },
    );
    return this.getEngagement(tenantId, engagementId);
  }

  async deleteEngagement(
    tenantId: string,
    engagementId: string,
    actor: WorkspaceActor,
  ): Promise<void> {
    requireFound(
      await this.db.securityEngagements.findByTenantAndId(tenantId, engagementId),
      "Security engagement not found",
    );
    const scanCount = await this.db.securityScans.countByEngagement(tenantId, engagementId);
    if (scanCount > 0) {
      throw ApiError.badRequest(
        `Engagement has ${scanCount} scan(s); scans keep the engagement history`,
      );
    }
    await this.db.securityEngagements.remove(engagementId);
    await this.audit.record(
      tenantId,
      { actorId: actor.id, actorEmail: actor.email },
      {
        action: "security.engagement.deleted",
        resourceType: "security_engagement",
        resourceId: engagementId,
        outcome: "SUCCESS",
      },
    );
  }

  /* ------------------------------------------------------------------ */
  /* Security report (Part B dashboards and reports)                     */
  /* ------------------------------------------------------------------ */

  /** Snapshot report computed exclusively from persisted records. */
  async report(tenantId: string): Promise<SecurityReportDTO> {
    const now = Date.now();
    const monthAgo = new Date(now - 30 * 24 * 60 * 60 * 1000);
    const [
      tenant,
      productTotal,
      productActive,
      engagementTotal,
      engagementActive,
      findingCounts,
      findingTotal,
      openSeverity,
      openScanner,
      topRepositories,
      resolved30d,
      scanTotal,
      scanFailed30d,
      runningScans,
    ] = await Promise.all([
      this.db.tenants.findById(tenantId),
      this.db.securityProducts.countByTenant(tenantId),
      this.db.securityProducts.countByTenant(tenantId, "ACTIVE"),
      this.db.securityEngagements.countByTenant(tenantId),
      this.db.securityEngagements.countActiveByTenant(tenantId),
      this.db.securityFindings.countsByTenant(tenantId),
      this.db.securityFindings.countByTenant(tenantId),
      this.db.securityFindings.countOpenBySeverity(tenantId),
      this.db.securityFindings.countOpenByScanner(tenantId),
      this.db.securityFindings.countOpenByRepositoryAll(tenantId, 10),
      this.db.securityFindings.countResolvedSince(tenantId, monthAgo),
      this.db.securityScans.countByTenant(tenantId),
      this.db.securityScans.countFailedSince(tenantId, monthAgo),
      this.db.securityScans.list(tenantId, { skip: 0, limit: 1 }, { status: "RUNNING" }),
    ]);
    const open =
      (findingCounts.byStatus.OPEN ?? 0) + (findingCounts.byStatus.CONFIRMED ?? 0);
    return {
      generatedAt: new Date().toISOString(),
      tenantName: tenant?.name ?? "Unknown tenant",
      products: { total: productTotal, active: productActive },
      engagements: { total: engagementTotal, active: engagementActive },
      findings: {
        total: findingTotal,
        open,
        resolved30d,
        bySeverity: openSeverity,
        byScanner: openScanner,
        topRepositories: Object.entries(topRepositories)
          .sort((a, b) => b[1] - a[1])
          .map(([repository, count]) => ({ repository, openFindings: count })),
      },
      scans: {
        total: scanTotal,
        failed30d: scanFailed30d,
        running: runningScans.total,
      },
    };
  }

  /* ------------------------------------------------------------------ */
  /* Internals                                                           */
  /* ------------------------------------------------------------------ */

  /** The engagement lead must be an active member of the same tenant. */
  private async validateLead(tenantId: string, leadUserId?: string): Promise<void> {
    if (!leadUserId) return;
    const user = await this.db.users.findById(leadUserId);
    if (!user || user.status !== "ACTIVE") {
      throw ApiError.badRequest("Engagement lead must be an active user");
    }
    const membership = await this.db.memberships.findByUserAndTenant(leadUserId, tenantId);
    if (!membership) {
      throw ApiError.badRequest("Engagement lead must be a member of this tenant");
    }
  }

  private validateDates(startDate?: string, endDate?: string): void {
    if (startDate && endDate && endDate < startDate) {
      throw ApiError.badRequest("endDate must not be before startDate");
    }
  }

  private toProductDto(
    record: SecurityProductRecord,
    openFindings: number,
    engagementCount: number,
  ): SecurityProductDTO {
    return {
      id: record.id,
      name: record.name,
      description: record.description,
      businessCriticality: record.businessCriticality,
      keyContact: record.keyContact,
      productType: record.productType,
      repository: record.repository,
      projectId: record.projectId,
      tags: record.tags,
      status: record.status as ProductStatus,
      openFindings,
      engagementCount,
      createdAt: record.createdAt.toISOString(),
      updatedAt: record.updatedAt.toISOString(),
    };
  }

  private toEngagementDto(
    record: SecurityEngagementRecord,
    scanCount: number,
    openFindings: number,
  ): SecurityEngagementDTO {
    return {
      id: record.id,
      productId: record.productId,
      name: record.name,
      description: record.description,
      leadUserId: record.leadUserId,
      startDate: record.startDate?.toISOString().slice(0, 10),
      endDate: record.endDate?.toISOString().slice(0, 10),
      repository: record.repository,
      branch: record.branch,
      status: record.status as EngagementStatus,
      scanCount,
      openFindings,
      createdAt: record.createdAt.toISOString(),
      updatedAt: record.updatedAt.toISOString(),
    };
  }
}
