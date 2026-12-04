import crypto from "node:crypto";
import { AUTH_LIMITS, AuthUser, Role, permissionsForRoles } from "@premortem/shared";
import { AppConfig } from "../config";
import { ApiError } from "../errors";
import { getLogger } from "../logger";
import { Db, InviteRecord, MembershipRecord, TenantRecord, UserRecord } from "../repos";
import { hashPassword, verifyPassword } from "../security/password";
import { AccessTokenClaims, TokenService, hashToken, safeEqual } from "../security/tokens";
import { AuditContext, AuditService } from "./auditService";

export interface ClientMeta {
  ip?: string;
  userAgent?: string;
}

export interface LoginResult {
  user: AuthUser;
  accessToken: string;
  /** Refresh token value — returned so API clients can manage the cookie. */
  refreshToken: string;
  csrfToken: string;
  expiresInSeconds: number;
  tenants: { id: string; name: string }[];
}

export interface RefreshResult {
  accessToken: string;
  refreshToken: string;
  csrfToken: string;
  expiresInSeconds: number;
}

const DUMMY_HASH = "$2b$12$C6UzMDM.H6dfI/f/IKcEeO7U8qY9G5t3xR2qVbNzJW9eUqXj6k0KS";

/** One-time installation claim shared by startup bootstrap and self-registration. */
export const INSTALLATION_KEY = "installation.completed";

export class AuthService {
  constructor(
    private readonly db: Db,
    private readonly tokens: TokenService,
    private readonly config: AppConfig,
    private readonly audit: AuditService,
  ) {}

  /**
   * Installation gate. Self-registration is closed in normal operation. The
   * first account may only be created when the installation is explicitly
   * open: in development with ALLOW_FIRST_USER_REGISTRATION=true, or with the
   * one-time BOOTSTRAP_TOKEN (constant-time compared) in any environment.
   * The claim is atomic (unique key), so concurrent attempts cannot mint two
   * administrators; a failed claim rolls back so setup can be retried.
   */
  async registerFirstUser(
    input: { name: string; email: string; password: string },
    bootstrapToken?: string,
  ): Promise<LoginResult> {
    const DENIED =
      "Self-registration is disabled. Ask an administrator for an invitation.";
    if (this.config.isProduction) {
      if (!this.config.BOOTSTRAP_TOKEN) {
        throw ApiError.forbidden(DENIED);
      }
      if (
        !bootstrapToken ||
        !safeEqual(bootstrapToken, this.config.BOOTSTRAP_TOKEN)
      ) {
        throw ApiError.forbidden(DENIED);
      }
    } else if (!this.config.allowFirstUserRegistration) {
      throw ApiError.forbidden(DENIED);
    }

    const existingCount = await this.db.users.countDocuments();
    if (existingCount > 0) {
      throw ApiError.forbidden(DENIED);
    }
    const claimed = await this.db.systemState.claim(
      INSTALLATION_KEY,
      new Date().toISOString(),
    );
    if (!claimed) {
      throw ApiError.forbidden("Installation has already been completed.");
    }
    try {
      const tenant = await this.ensureDefaultTenant();
      const user = await this.createUserWithRole(
        tenant,
        input.email,
        input.name,
        input.password,
        "SUPER_ADMIN",
      );
      await this.audit.record(tenant.id, this.ctxFor(user), {
        action: "auth.register",
        resourceType: "user",
        resourceId: user.id,
        outcome: "SUCCESS",
        metadata: { role: "SUPER_ADMIN" },
      });
      return this.issueLoginResult(user, tenant, undefined);
    } catch (err) {
      // Setup failed mid-flight — release the claim so installation can be retried.
      await this.db.systemState.release(INSTALLATION_KEY);
      throw err;
    }
  }

  async login(
    input: { email: string; password: string },
    meta: ClientMeta,
  ): Promise<LoginResult> {
    const email = input.email.toLowerCase();
    await this.assertNotLocked(email);

    const user = await this.db.users.findByEmail(email);
    const passwordOk = await verifyPassword(
      input.password,
      user?.passwordHash ?? DUMMY_HASH,
    );

    if (!user || !passwordOk || user.status === "SUSPENDED" || user.status === "INVITED") {
      await this.recordFailedAttempt(email);
      if (user) {
        const tenantId = (await this.db.memberships.listByUser(user.id))[0]?.tenantId;
        if (tenantId) {
          await this.audit.record(tenantId, this.ctxFor(user, meta), {
            action: "auth.login_failed",
            resourceType: "user",
            resourceId: user.id,
            outcome: "FAILURE",
          });
        }
      }
      throw ApiError.unauthorized("Invalid email or password");
    }

    const memberships = await this.db.memberships.listByUser(user.id);
    const membership = memberships[0];
    if (!membership) {
      throw ApiError.unauthorized("This account is not a member of any organization");
    }
    const tenant = await this.db.tenants.findById(membership.tenantId);
    if (!tenant) {
      throw ApiError.unauthorized("This account's organization no longer exists");
    }
    const tenants = await this.tenantsFor(memberships);

    await this.db.loginAttempts.reset(email);
    await this.db.users.markLogin(user.id);

    await this.audit.record(membership.tenantId, this.ctxFor(user, meta), {
      action: "auth.login",
      resourceType: "user",
      resourceId: user.id,
      outcome: "SUCCESS",
    });
    return this.issueLoginResult(user, tenant, membership, meta);
  }

  async refresh(
    refreshToken: string,
    csrfToken: string,
    meta: ClientMeta,
  ): Promise<RefreshResult> {
    const session = await this.db.sessions.findByTokenHash(hashToken(refreshToken));
    if (!session) {
      throw ApiError.unauthorized("Invalid refresh token");
    }
    if (session.replacedById) {
      // Reuse of a rotated token ⇒ likely theft ⇒ revoke the whole family.
      // Checked before revokedAt so replays of rotated tokens still trigger
      // family-wide revocation even though rotation now revokes the old
      // session immediately (defense in depth).
      await this.db.sessions.revokeFamily(session.familyId);
      await this.audit.record(session.tenantId, {
        actorId: session.userId,
        actorEmail: "unknown",
        ip: meta.ip,
        userAgent: meta.userAgent,
      }, {
        action: "auth.refresh_reuse_detected",
        resourceType: "session",
        resourceId: session.id,
        outcome: "DENIED",
      });
      throw ApiError.unauthorized("Session reuse detected — please log in again");
    }
    if (session.revokedAt) {
      throw ApiError.unauthorized("Invalid refresh token");
    }
    if (session.expiresAt.getTime() < Date.now()) {
      throw ApiError.unauthorized("Session expired — please log in again");
    }
    if (!safeEqual(session.csrfHash, hashToken(csrfToken))) {
      throw ApiError.unauthorized("CSRF validation failed");
    }
    const user = await this.db.users.findById(session.userId);
    if (!user || user.status === "SUSPENDED") {
      throw ApiError.unauthorized("Account unavailable");
    }
    const membership = await this.db.memberships.findByUserAndTenant(
      user.id,
      session.tenantId,
    );
    if (!membership) {
      throw ApiError.unauthorized("Membership no longer active");
    }

    // Rotate: new session linked into the same family; old marked replaced.
    const pair = this.tokens.createTokenPair();
    const newSession = await this.db.sessions.create({
      userId: user.id,
      tenantId: session.tenantId,
      tokenHash: pair.refreshTokenHash,
      familyId: session.familyId,
      csrfHash: pair.csrfHash,
      expiresAt: pair.refreshExpiresAt,
      ip: meta.ip,
      userAgent: meta.userAgent,
    });
    await this.db.sessions.markReplaced(session.id, newSession.id);
    // The rotated session is revoked: its access token stops working
    // immediately (authenticate checks session liveness per request).
    await this.db.sessions.revoke(session.id);

    const accessToken = this.tokens.signAccessToken(this.claims(user, membership, newSession.id));
    return {
      accessToken,
      refreshToken: pair.refreshToken,
      csrfToken: pair.csrfToken,
      expiresInSeconds: this.config.JWT_ACCESS_TTL_MINUTES * 60,
    };
  }

  async logout(refreshToken: string, csrfToken: string, meta: ClientMeta): Promise<void> {
    const session = await this.db.sessions.findByTokenHash(hashToken(refreshToken));
    if (session) {
      if (safeEqual(session.csrfHash, hashToken(csrfToken))) {
        await this.db.sessions.revoke(session.id);
        await this.audit.record(session.tenantId, {
          actorId: session.userId,
          actorEmail: "unknown",
          ip: meta.ip,
          userAgent: meta.userAgent,
        }, {
          action: "auth.logout",
          resourceType: "session",
          resourceId: session.id,
          outcome: "SUCCESS",
        });
      }
    }
    // Logout is idempotent — never leak whether a token existed.
  }

  async changePassword(
    claims: AccessTokenClaims,
    input: { currentPassword: string; newPassword: string },
    meta: ClientMeta,
  ): Promise<void> {
    const user = await this.db.users.findById(claims.sub);
    if (!user) throw ApiError.unauthorized();
    const ok = await verifyPassword(input.currentPassword, user.passwordHash);
    if (!ok) {
      await this.audit.record(claims.tenantId, {
        actorId: user.id,
        actorEmail: user.email,
        ip: meta.ip,
        userAgent: meta.userAgent,
      }, {
        action: "auth.password_change",
        resourceType: "user",
        resourceId: user.id,
        outcome: "FAILURE",
      });
      throw ApiError.badRequest("Current password is incorrect");
    }
    const passwordHash = await hashPassword(input.newPassword);
    await this.db.users.updatePassword(user.id, passwordHash);
    // Invalidate all other sessions; the current session stays alive.
    await this.db.sessions.revokeAllForUser(user.id, claims.sid);
    await this.audit.record(claims.tenantId, this.ctxFor(user, meta), {
      action: "auth.password_change",
      resourceType: "user",
      resourceId: user.id,
      outcome: "SUCCESS",
    });
  }

  async forgotPassword(email: string): Promise<string | undefined> {
    const user = await this.db.users.findByEmail(email.toLowerCase());
    if (!user) {
      // Uniform response — do not reveal account existence.
      return undefined;
    }
    await this.db.passwordResets.invalidateForUser(user.id);
    const token = crypto.randomBytes(32).toString("base64url");
    const reset = await this.db.passwordResets.create({
      userId: user.id,
      tokenHash: hashToken(token),
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
    });
    const memberships = await this.db.memberships.listByUser(user.id);
    const tenantId = memberships[0]?.tenantId ?? "";
    await this.audit.record(tenantId, {
      actorId: user.id,
      actorEmail: user.email,
    }, {
      action: "auth.password_reset_requested",
      resourceType: "user",
      resourceId: user.id,
      outcome: "INFO",
    });
    // Phase 1: notification delivery is recorded in the outbox pattern; the
    // SMTP/Teams/Slack connectors arrive in Phase 2. In development the token
    // is returned so the flow can be tested end-to-end.
    getLogger().info(
      { userId: user.id, resetId: reset.id },
      "password reset requested (notification outbox)",
    );
    return this.config.isProduction ? undefined : token;
  }

  async resetPassword(input: { token: string; password: string }): Promise<void> {
    const tokenHash = hashToken(input.token);
    const reset = await this.db.passwordResets.findByTokenHash(tokenHash);
    if (!reset || reset.usedAt || reset.expiresAt.getTime() < Date.now()) {
      throw ApiError.badRequest("This reset link is invalid or has expired");
    }
    const user = await this.db.users.findById(reset.userId);
    if (!user) throw ApiError.badRequest("This reset link is invalid or has expired");
    const passwordHash = await hashPassword(input.password);
    await this.db.users.updatePassword(user.id, passwordHash);
    await this.db.passwordResets.markUsed(reset.id);
    await this.db.sessions.revokeAllForUser(user.id);
    const tenantId = (await this.db.memberships.listByUser(user.id))[0]?.tenantId;
    if (tenantId) {
      await this.audit.record(tenantId, {
        actorId: user.id,
        actorEmail: user.email,
      }, {
        action: "auth.password_reset",
        resourceType: "user",
        resourceId: user.id,
        outcome: "SUCCESS",
      });
    }
  }

  async invite(
    tenantId: string,
    input: { email: string; role: Role },
    actor: { id: string; email: string },
  ): Promise<{ invite: InviteRecord; token: string }> {
    const existing = await this.db.users.findByEmail(input.email.toLowerCase());
    if (existing) {
      throw ApiError.conflict("A user with this email already exists");
    }
    const token = crypto.randomBytes(32).toString("base64url");
    const invite = await this.db.invites.create({
      tenantId,
      email: input.email.toLowerCase(),
      role: input.role,
      tokenHash: hashToken(token),
      expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
      invitedById: actor.id,
    });
    await this.audit.record(tenantId, {
      actorId: actor.id,
      actorEmail: actor.email,
    }, {
      action: "auth.invite_created",
      resourceType: "invite",
      resourceId: invite.id,
      outcome: "SUCCESS",
      metadata: { email: invite.email, role: invite.role },
    });
    return { invite, token };
  }

  async acceptInvite(
    input: { token: string; name: string; password: string },
    meta: ClientMeta,
  ): Promise<LoginResult> {
    const invite = await this.db.invites.findByTokenHash(hashToken(input.token));
    if (!invite || invite.acceptedAt || invite.expiresAt.getTime() < Date.now()) {
      throw ApiError.badRequest("This invitation is invalid or has expired");
    }
    const existing = await this.db.users.findByEmail(invite.email);
    if (existing) {
      throw ApiError.conflict("A user with this email already exists");
    }
    const tenant = await this.findTenant(invite.tenantId);
    if (!tenant) {
      throw ApiError.badRequest("This invitation references an unknown organization");
    }
    const user = await this.createUserWithRole(
      tenant,
      invite.email,
      input.name,
      input.password,
      invite.role,
    );
    await this.db.invites.markAccepted(invite.id);
    await this.audit.record(tenant.id, this.ctxFor(user, meta), {
      action: "auth.invite_accepted",
      resourceType: "invite",
      resourceId: invite.id,
      outcome: "SUCCESS",
      metadata: { role: invite.role },
    });
    const membership = await this.db.memberships.findByUserAndTenant(
      user.id,
      tenant.id,
    );
    if (!membership) {
      throw ApiError.unauthorized("Membership creation failed");
    }
    return this.issueLoginResult(user, tenant, membership, meta);
  }

  // ---- internals ---------------------------------------------------------

  private async ensureDefaultTenant(): Promise<TenantRecord> {
    const existing = await this.db.tenants.findByName(this.config.DEFAULT_TENANT_NAME);
    if (existing) return existing;
    return this.db.tenants.create({
      name: this.config.DEFAULT_TENANT_NAME,
      slug: this.config.DEFAULT_TENANT_NAME.toLowerCase().replace(/[^a-z0-9]+/g, "-"),
    });
  }

  private async findTenant(id: string): Promise<TenantRecord | null> {
    return this.db.tenants.findById(id);
  }

  private async tenantsFor(
    memberships: MembershipRecord[],
  ): Promise<{ id: string; name: string }[]> {
    const out: { id: string; name: string }[] = [];
    for (const m of memberships) {
      const t = await this.findTenant(m.tenantId);
      if (t) out.push({ id: t.id, name: t.name });
    }
    return out;
  }

  private async createUserWithRole(
    tenant: TenantRecord,
    email: string,
    name: string,
    password: string,
    role: Role,
  ): Promise<UserRecord> {
    const passwordHash = await hashPassword(password);
    const user = await this.db.users.create({
      email: email.toLowerCase(),
      passwordHash,
      name,
      status: "ACTIVE",
    });
    await this.db.memberships.create({
      userId: user.id,
      tenantId: tenant.id,
      role,
    });
    return user;
  }

  private claims(
    user: UserRecord,
    membership: MembershipRecord,
    sessionId: string,
  ): AccessTokenClaims {
    return {
      sub: user.id,
      tenantId: membership.tenantId,
      sid: sessionId,
      role: membership.role,
    };
  }

  private async issueLoginResult(
    user: UserRecord,
    tenant: TenantRecord,
    membership: MembershipRecord | undefined,
    meta?: ClientMeta,
  ): Promise<LoginResult> {
    const activeMembership =
      membership ??
      (await this.db.memberships.findByUserAndTenant(user.id, tenant.id)) ??
      (await this.db.memberships.listByUser(user.id))[0];
    if (!activeMembership) {
      throw ApiError.unauthorized("No active membership for this account");
    }
    const pair = this.tokens.createTokenPair();
    const session = await this.db.sessions.create({
      userId: user.id,
      tenantId: activeMembership.tenantId,
      tokenHash: pair.refreshTokenHash,
      familyId: crypto.randomUUID(),
      csrfHash: pair.csrfHash,
      expiresAt: pair.refreshExpiresAt,
      ip: meta?.ip,
      userAgent: meta?.userAgent,
    });
    const accessToken = this.tokens.signAccessToken(
      this.claims(user, activeMembership, session.id),
    );
    const memberships = await this.db.memberships.listByUser(user.id);
    return {
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        status: user.status,
        role: activeMembership.role,
        permissions: permissionsForRole(activeMembership.role),
        tenantId: activeMembership.tenantId,
        tenantName: tenant.name,
        csrfToken: pair.csrfToken,
      },
      accessToken,
      refreshToken: pair.refreshToken,
      csrfToken: pair.csrfToken,
      expiresInSeconds: this.config.JWT_ACCESS_TTL_MINUTES * 60,
      tenants: await this.tenantsFor(memberships),
    };
  }

  private async assertNotLocked(email: string): Promise<void> {
    const attempt = await this.db.loginAttempts.findByEmail(email);
    if (attempt?.lockedUntil && attempt.lockedUntil.getTime() > Date.now()) {
      const remainingMin = Math.ceil(
        (attempt.lockedUntil.getTime() - Date.now()) / 60000,
      );
      throw new ApiError(
        423,
        "ACCOUNT_LOCKED",
        `Account locked after too many failed attempts. Try again in ${remainingMin} minute(s).`,
      );
    }
  }

  private async recordFailedAttempt(email: string): Promise<void> {
    const attempt = await this.db.loginAttempts.findByEmail(email);
    const failures = (attempt?.failures ?? 0) + 1;
    const lockedUntil =
      failures >= AUTH_LIMITS.MAX_FAILED_LOGINS
        ? new Date(Date.now() + AUTH_LIMITS.LOCKOUT_MINUTES * 60 * 1000)
        : undefined;
    await this.db.loginAttempts.recordFailure(email, failures, lockedUntil);
  }

  private ctxFor(user: UserRecord, meta?: ClientMeta): AuditContext {
    return {
      actorId: user.id,
      actorEmail: user.email,
      ip: meta?.ip,
      userAgent: meta?.userAgent,
    };
  }
}

function permissionsForRole(role: Role): AuthUser["permissions"] {
  return [...permissionsForRoles([role])] as AuthUser["permissions"];
}
