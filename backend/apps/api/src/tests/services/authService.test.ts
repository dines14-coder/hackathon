import { describe, expect, it } from "vitest";
import { AUTH_LIMITS } from "@premortem/shared";
import { AuthService } from "../../services/authService";
import { AuditService } from "../../services/auditService";
import { TokenService, hashToken } from "../../security/tokens";
import { Db } from "../../repos";
import { createFakeDb } from "../helpers/fakeDb";
import { testConfig } from "../helpers/testConfig";

const PASSWORD = "Passw0rd!Secure1";
const NEW_PASSWORD = "NewPassw0rd!Secure2";

async function setup() {
  const db = createFakeDb();
  const config = testConfig();
  const tokens = new TokenService(config);
  const audit = new AuditService(db);
  const auth = new AuthService(db, tokens, config, audit);
  return { db, config, tokens, audit, auth };
}

describe("AuthService", () => {
  describe("registerFirstUser", () => {
    it("creates the first user as SUPER_ADMIN of the default tenant", async () => {
      const { db, auth } = await setup();
      const result = await auth.registerFirstUser({
        name: "Admin User",
        email: "admin@test.org",
        password: PASSWORD,
      });
      expect(result.user.role).toBe("SUPER_ADMIN");
      expect(result.user.tenantName).toBe("TestOrg");
      expect(result.user.permissions).toContain("tenant:manage");
      expect(result.tenants).toHaveLength(1);
      expect(result.accessToken).toBeTruthy();

      // The refresh token is persisted hashed, never in plaintext.
      const session = await db.sessions.findByTokenHash(hashToken(result.refreshToken));
      expect(session).not.toBeNull();
      expect(session?.userId).toBe(result.user.id);
      expect(await db.tenants.findByName("TestOrg")).not.toBeNull();
    });

    it("rejects self-registration once users exist", async () => {
      const { auth } = await setup();
      await auth.registerFirstUser({
        name: "Admin User",
        email: "admin@test.org",
        password: PASSWORD,
      });
      await expect(
        auth.registerFirstUser({
          name: "Other",
          email: "other@test.org",
          password: PASSWORD,
        }),
      ).rejects.toMatchObject({ status: 403, code: "FORBIDDEN" });
    });
  });

  describe("login + lockout", () => {
    const seedAdmin = async (auth: AuthService) => {
      await auth.registerFirstUser({
        name: "Admin User",
        email: "admin@test.org",
        password: PASSWORD,
      });
    };

    it("logs in with valid credentials and records the event", async () => {
      const { db, tokens, auth } = await setup();
      await seedAdmin(auth);
      const result = await auth.login(
        { email: "admin@test.org", password: PASSWORD },
        { ip: "1.2.3.4" },
      );
      const claims = tokens.verifyAccessToken(result.accessToken);
      expect(claims.sub).toBe(result.user.id);
      expect(claims.tenantId).toBe(result.user.tenantId);
      expect(claims.role).toBe("SUPER_ADMIN");
      expect(claims.sid).toBeTruthy();

      const logs = await db.auditLogs.list(
        result.user.tenantId,
        { skip: 0, limit: 20 },
        { action: "auth.login" },
      );
      expect(logs.total).toBe(1);
    });

    it("returns 401 for a wrong password and counts the failure", async () => {
      const { db, auth } = await setup();
      await seedAdmin(auth);
      await expect(
        auth.login({ email: "admin@test.org", password: "wrong" }, {}),
      ).rejects.toMatchObject({ status: 401 });
      const attempt = await db.loginAttempts.findByEmail("admin@test.org");
      expect(attempt?.failures).toBe(1);
    });

    it("does not audit failed logins for unknown accounts", async () => {
      const { db, auth } = await setup();
      const admin = await auth.registerFirstUser({
        name: "Admin User",
        email: "admin@test.org",
        password: PASSWORD,
      });
      await expect(
        auth.login({ email: "ghost@test.org", password: "wrong" }, {}),
      ).rejects.toMatchObject({ status: 401 });
      const logs = await db.auditLogs.list(
        admin.user.tenantId,
        { skip: 0, limit: 20 },
        { action: "auth.login_failed" },
      );
      expect(logs.total).toBe(0);
    });

    it("locks the account after MAX_FAILED_LOGINS failures (423)", async () => {
      const { db, auth } = await setup();
      await seedAdmin(auth);
      for (let i = 0; i < AUTH_LIMITS.MAX_FAILED_LOGINS; i++) {
        await expect(
          auth.login({ email: "admin@test.org", password: "wrong" }, {}),
        ).rejects.toMatchObject({ status: 401 });
      }
      const attempt = await db.loginAttempts.findByEmail("admin@test.org");
      expect(attempt?.lockedUntil).toBeDefined();

      // Even the correct password is refused while the account is locked.
      await expect(
        auth.login({ email: "admin@test.org", password: PASSWORD }, {}),
      ).rejects.toMatchObject({ status: 423, code: "ACCOUNT_LOCKED" });
    });

    it("resets the failure counter after a successful login", async () => {
      const { db, auth } = await setup();
      await seedAdmin(auth);
      await expect(
        auth.login({ email: "admin@test.org", password: "wrong" }, {}),
      ).rejects.toMatchObject({ status: 401 });
      await expect(
        auth.login({ email: "admin@test.org", password: "wrong" }, {}),
      ).rejects.toMatchObject({ status: 401 });
      await auth.login({ email: "admin@test.org", password: PASSWORD }, {});
      expect(await db.loginAttempts.findByEmail("admin@test.org")).toBeNull();
    });
  });

  describe("refresh rotation", () => {
    const seedAndLogin = async () => {
      const ctx = await setup();
      await ctx.auth.registerFirstUser({
        name: "Admin User",
        email: "admin@test.org",
        password: PASSWORD,
      });
      const login = await ctx.auth.login(
        { email: "admin@test.org", password: PASSWORD },
        {},
      );
      return { ...ctx, login };
    };

    it("rotates the session and links the family", async () => {
      const { db, auth, login } = await seedAndLogin();
      const rotated = await auth.refresh(login.refreshToken, login.csrfToken, {});
      expect(rotated.accessToken).toBeTruthy();
      expect(rotated.refreshToken).not.toBe(login.refreshToken);

      const oldSession = await db.sessions.findByTokenHash(hashToken(login.refreshToken));
      expect(oldSession?.replacedById).toBeDefined();
      const newSession = await db.sessions.findByTokenHash(hashToken(rotated.refreshToken));
      expect(newSession?.familyId).toBe(oldSession?.familyId);
    });

    it("detects reuse of a rotated token and revokes the family", async () => {
      const { db, auth, login } = await seedAndLogin();
      const rotated = await auth.refresh(login.refreshToken, login.csrfToken, {});

      await expect(
        auth.refresh(login.refreshToken, login.csrfToken, {}),
      ).rejects.toMatchObject({ status: 401 });

      const newSession = await db.sessions.findByTokenHash(hashToken(rotated.refreshToken));
      expect(newSession?.revokedAt).toBeDefined();
      await expect(
        auth.refresh(rotated.refreshToken, rotated.csrfToken, {}),
      ).rejects.toMatchObject({ status: 401 });
    });

    it("rejects a wrong CSRF token", async () => {
      const { auth, login } = await seedAndLogin();
      await expect(
        auth.refresh(login.refreshToken, "not-the-csrf-token", {}),
      ).rejects.toMatchObject({ status: 401 });
    });

    it("rejects unknown refresh tokens", async () => {
      const { auth } = await setup();
      await expect(auth.refresh("unknown-token", "x", {})).rejects.toMatchObject({
        status: 401,
      });
    });
  });

  describe("logout", () => {
    it("revokes the session and is idempotent", async () => {
      const { db, auth } = await setup();
      await auth.registerFirstUser({
        name: "Admin User",
        email: "admin@test.org",
        password: PASSWORD,
      });
      const login = await auth.login(
        { email: "admin@test.org", password: PASSWORD },
        {},
      );
      await auth.logout(login.refreshToken, login.csrfToken, {});
      const session = await db.sessions.findByTokenHash(hashToken(login.refreshToken));
      expect(session?.revokedAt).toBeDefined();

      // Idempotent — no throw, no existence leak.
      await expect(
        auth.logout(login.refreshToken, login.csrfToken, {}),
      ).resolves.toBeUndefined();
      await expect(
        auth.refresh(login.refreshToken, login.csrfToken, {}),
      ).rejects.toMatchObject({ status: 401 });
    });
  });

  describe("password reset", () => {
    it("issues a dev token and resets the password", async () => {
      const { auth } = await setup();
      await auth.registerFirstUser({
        name: "Admin User",
        email: "admin@test.org",
        password: PASSWORD,
      });
      const devToken = await auth.forgotPassword("admin@test.org");
      expect(devToken).toBeTruthy();

      await auth.resetPassword({ token: devToken!, password: NEW_PASSWORD });
      await expect(
        auth.login({ email: "admin@test.org", password: PASSWORD }, {}),
      ).rejects.toMatchObject({ status: 401 });
      await auth.login({ email: "admin@test.org", password: NEW_PASSWORD }, {});
    });

    it("rejects token reuse", async () => {
      const { auth } = await setup();
      await auth.registerFirstUser({
        name: "Admin User",
        email: "admin@test.org",
        password: PASSWORD,
      });
      const devToken = await auth.forgotPassword("admin@test.org");
      await auth.resetPassword({ token: devToken!, password: NEW_PASSWORD });
      await expect(
        auth.resetPassword({ token: devToken!, password: NEW_PASSWORD }),
      ).rejects.toMatchObject({ status: 400 });
    });

    it("returns nothing for unknown accounts (uniform response)", async () => {
      const { auth } = await setup();
      await auth.registerFirstUser({
        name: "Admin User",
        email: "admin@test.org",
        password: PASSWORD,
      });
      expect(await auth.forgotPassword("ghost@test.org")).toBeUndefined();
    });
  });

  describe("invitations", () => {
    const seedAdminAndInvite = async () => {
      const ctx = await setup();
      const admin = await ctx.auth.registerFirstUser({
        name: "Admin User",
        email: "admin@test.org",
        password: PASSWORD,
      });
      const { token, invite } = await ctx.auth.invite(
        admin.user.tenantId,
        { email: "dev@test.org", role: "DEVELOPER" },
        { id: admin.user.id, email: admin.user.email },
      );
      return { ...ctx, admin, token, invite };
    };

    it("invites and accepts with the assigned role", async () => {
      const { db, auth, token, invite } = await seedAdminAndInvite();
      const accepted = await auth.acceptInvite(
        { token, name: "Dev One", password: PASSWORD },
        {},
      );
      expect(accepted.user.role).toBe("DEVELOPER");
      expect(accepted.user.email).toBe("dev@test.org");
      expect(accepted.user.permissions).toContain("pipeline:execute");
      expect(accepted.user.permissions).not.toContain("user:manage");

      const stored = await db.invites.findByTokenHash(hashToken(token));
      expect(stored?.id).toBe(invite.id);
      expect(stored?.acceptedAt).toBeDefined();
    });

    it("rejects accepting an already-used invitation", async () => {
      const { auth, token } = await seedAdminAndInvite();
      await auth.acceptInvite({ token, name: "Dev One", password: PASSWORD }, {});
      await expect(
        auth.acceptInvite({ token, name: "Dev Two", password: PASSWORD }, {}),
      ).rejects.toMatchObject({ status: 400 });
    });

    it("rejects inviting an existing account", async () => {
      const { auth, admin } = await seedAdminAndInvite();
      await expect(
        auth.invite(
          admin.user.tenantId,
          { email: "admin@test.org", role: "DEVELOPER" },
          { id: admin.user.id, email: admin.user.email },
        ),
      ).rejects.toMatchObject({ status: 409 });
    });
  });

  describe("changePassword", () => {
    it("rejects a wrong current password", async () => {
      const { tokens, auth } = await setup();
      await auth.registerFirstUser({
        name: "Admin User",
        email: "admin@test.org",
        password: PASSWORD,
      });
      const login = await auth.login(
        { email: "admin@test.org", password: PASSWORD },
        {},
      );
      const claims = tokens.verifyAccessToken(login.accessToken);
      await expect(
        auth.changePassword(
          claims,
          { currentPassword: "wrong", newPassword: NEW_PASSWORD },
          {},
        ),
      ).rejects.toMatchObject({ status: 400 });
    });

    it("changes the password and revokes other sessions only", async () => {
      const { db, tokens, auth } = await setup();
      await auth.registerFirstUser({
        name: "Admin User",
        email: "admin@test.org",
        password: PASSWORD,
      });
      const sessionA = await auth.login(
        { email: "admin@test.org", password: PASSWORD },
        {},
      );
      const sessionB = await auth.login(
        { email: "admin@test.org", password: PASSWORD },
        {},
      );
      const claimsA = tokens.verifyAccessToken(sessionA.accessToken);
      await auth.changePassword(
        claimsA,
        { currentPassword: PASSWORD, newPassword: NEW_PASSWORD },
        {},
      );

      const recA = await db.sessions.findByTokenHash(hashToken(sessionA.refreshToken));
      const recB = await db.sessions.findByTokenHash(hashToken(sessionB.refreshToken));
      expect(recA?.revokedAt).toBeUndefined();
      expect(recB?.revokedAt).toBeDefined();

      await expect(
        auth.login({ email: "admin@test.org", password: PASSWORD }, {}),
      ).rejects.toMatchObject({ status: 401 });
      await auth.login({ email: "admin@test.org", password: NEW_PASSWORD }, {});
    });
  });
});
