import { ListResponse, Role, UserDTO, UserStatus } from "@premortem/shared";
import { ApiError } from "../errors";
import { Db, ListOptions, MembershipRecord, UserRecord } from "../repos";
import { AuditService } from "./auditService";

export interface Actor {
  id: string;
  email: string;
  role: Role;
}

export class UserService {
  constructor(
    private readonly db: Db,
    private readonly audit: AuditService,
  ) {}

  async list(
    tenantId: string,
    opts: ListOptions,
    filters: { q?: string },
  ): Promise<ListResponse<UserDTO>> {
    const result = await this.db.memberships.listByTenant(tenantId, opts);
    const users = await this.db.users.listByIds(
      result.items.map((m) => m.userId),
    );
    const userById = new Map(users.map((u) => [u.id, u]));
    let items = result.items
      .map((m) => {
        const user = userById.get(m.userId);
        return user ? { membership: m, user } : null;
      })
      .filter(
        (x): x is { membership: MembershipRecord; user: UserRecord } =>
          x !== null,
      )
      .map(({ membership, user }) => toUserDto(user, membership.role));

    if (filters.q) {
      const q = filters.q.toLowerCase();
      items = items.filter(
        (u) =>
          u.email.toLowerCase().includes(q) || u.name.toLowerCase().includes(q),
      );
    }
    return {
      items,
      page: Math.floor(opts.skip / opts.limit) + 1,
      pageSize: opts.limit,
      total: result.total,
    };
  }

  async updateRole(
    tenantId: string,
    actor: Actor,
    userId: string,
    role: Role,
  ): Promise<void> {
    const membership = await this.db.memberships.findByUserAndTenant(
      userId,
      tenantId,
    );
    if (!membership) throw ApiError.notFound("User not found in this organization");
    if (membership.role === "SUPER_ADMIN") {
      throw ApiError.forbidden("The Super Admin role cannot be changed");
    }
    if (actor.id === userId) {
      throw ApiError.forbidden("You cannot change your own role");
    }
    await this.db.memberships.updateRole(membership.id, role);
    await this.audit.record(tenantId, {
      actorId: actor.id,
      actorEmail: actor.email,
    }, {
      action: "user.role_updated",
      resourceType: "user",
      resourceId: userId,
      outcome: "SUCCESS",
      metadata: { from: membership.role, to: role },
    });
  }

  async updateStatus(
    tenantId: string,
    actor: Actor,
    userId: string,
    status: UserStatus,
  ): Promise<void> {
    const membership = await this.db.memberships.findByUserAndTenant(
      userId,
      tenantId,
    );
    if (!membership) throw ApiError.notFound("User not found in this organization");
    if (membership.role === "SUPER_ADMIN") {
      throw ApiError.forbidden("The Super Admin account cannot be suspended");
    }
    if (actor.id === userId) {
      throw ApiError.forbidden("You cannot change your own status");
    }
    await this.db.users.updateStatus(userId, status);
    if (status === "SUSPENDED") {
      await this.db.sessions.revokeAllForUser(userId);
    }
    await this.audit.record(tenantId, {
      actorId: actor.id,
      actorEmail: actor.email,
    }, {
      action: "user.status_updated",
      resourceType: "user",
      resourceId: userId,
      outcome: "SUCCESS",
      metadata: { status },
    });
  }
}

export function toUserDto(user: UserRecord, role: Role): UserDTO {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    status: user.status,
    role,
    lastLoginAt: user.lastLoginAt?.toISOString(),
    createdAt: user.createdAt.toISOString(),
  };
}
