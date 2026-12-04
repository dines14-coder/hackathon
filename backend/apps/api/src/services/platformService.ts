import { DashboardStatsDTO } from "@premortem/shared";
import { Db } from "../repos";
import { toAuditDto } from "./auditService";

/** Dashboard statistics computed exclusively from persisted data. */
export class PlatformService {
  constructor(private readonly db: Db) {}

  async stats(tenantId: string): Promise<DashboardStatsDTO> {
    const [
      projects,
      activeProjects,
      environments,
      environmentsByKind,
      users,
      pendingInvites,
      recentAudit,
    ] = await Promise.all([
      this.db.projects.countByTenant(tenantId),
      this.db.projects.countByTenant(tenantId, "ACTIVE"),
      this.db.environments.countByTenant(tenantId),
      this.db.environments.countByKind(tenantId),
      this.db.memberships.countByTenant(tenantId),
      this.db.invites.countPendingByTenant(tenantId),
      this.db.auditLogs.list(tenantId, { skip: 0, limit: 8 }, {}),
    ]);
    return {
      projects,
      activeProjects,
      environments,
      environmentsByKind,
      users,
      pendingInvites,
      recentActivity: recentAudit.items.map(toAuditDto),
    };
  }
}
