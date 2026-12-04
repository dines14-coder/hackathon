import { describe, expect, it, vi } from "vitest";
import type { Socket } from "socket.io";
import { createSocketAuth } from "../../socket/platform";
import { AuthService } from "../../services/authService";
import { AuditService } from "../../services/auditService";
import { TokenService } from "../../security/tokens";
import { hashPassword } from "../../security/password";
import { createFakeDb } from "../helpers/fakeDb";
import { testConfig } from "../helpers/testConfig";

/**
 * Phase 1.1 / 2.4 — WebSocket handshakes must be authenticated with the same
 * trust rules as HTTP: valid token, tenant membership, account status and
 * session liveness.
 */
const PASSWORD = "Passw0rd!Secure1";

function fakeSocket(authToken: string) {
  const socket = {
    handshake: { auth: { token: authToken } },
    data: {} as Record<string, unknown>,
  } as unknown as Socket;
  const next = vi.fn<(err?: Error) => void>();
  return { socket, next };
}

async function setup() {
  const db = createFakeDb();
  const config = testConfig();
  const tokens = new TokenService(config);
  const audit = new AuditService(db);
  const auth = new AuthService(db, tokens, config, audit);
  const reg = await auth.registerFirstUser({
    name: "Admin User",
    email: "admin@test.org",
    password: PASSWORD,
  });
  const socketAuth = createSocketAuth(db, tokens);
  return { db, tokens, auth, socketAuth, reg };
}

describe("socket platform authentication", () => {
  it("accepts a valid token for an active session", async () => {
    const { socketAuth, reg } = await setup();
    const { socket, next } = fakeSocket(reg.accessToken);
    await socketAuth(socket, next);
    expect(next).toHaveBeenCalledWith();
    expect(socket.data.tenantId).toBe(reg.user.tenantId);
    expect(socket.data.userId).toBe(reg.user.id);
  });

  it("rejects a missing token", async () => {
    const { socketAuth } = await setup();
    const { socket, next } = fakeSocket("");
    await socketAuth(socket, next);
    expect(next).toHaveBeenCalledWith(expect.any(Error));
  });

  it("rejects a malformed token", async () => {
    const { socketAuth } = await setup();
    const { socket, next } = fakeSocket("not-a-jwt");
    await socketAuth(socket, next);
    expect(next).toHaveBeenCalledWith(expect.any(Error));
  });

  it("rejects a token signed with a different secret", async () => {
    const { db, tokens, socketAuth, reg } = await setup();
    const otherTokens = new TokenService(
      testConfig({ JWT_SECRET: "another-test-jwt-secret-0123456789abcdef" }),
    );
    const forged = otherTokens.signAccessToken({
      sub: reg.user.id,
      tenantId: reg.user.tenantId,
      sid: "whatever",
      role: "SUPER_ADMIN",
    });
    const { socket, next } = fakeSocket(forged);
    await socketAuth(socket, next);
    expect(next).toHaveBeenCalledWith(expect.any(Error));
    void db;
    void tokens;
  });

  it("rejects a suspended user", async () => {
    const { db, socketAuth, reg } = await setup();
    await db.users.updateStatus(reg.user.id, "SUSPENDED");
    const { socket, next } = fakeSocket(reg.accessToken);
    await socketAuth(socket, next);
    expect(next).toHaveBeenCalledWith(expect.any(Error));
  });

  it("rejects a revoked session", async () => {
    const { db, tokens, socketAuth, reg } = await setup();
    const claims = tokens.verifyAccessToken(reg.accessToken);
    await db.sessions.revoke(claims.sid);
    const { socket, next } = fakeSocket(reg.accessToken);
    await socketAuth(socket, next);
    expect(next).toHaveBeenCalledWith(expect.any(Error));
  });

  it("rejects a token whose tenant membership does not exist", async () => {
    const { db, tokens, socketAuth } = await setup();
    // Seed a user WITHOUT any membership, plus a live session for them.
    const user = await db.users.create({
      email: "outsider@test.org",
      passwordHash: await hashPassword(PASSWORD),
      name: "Outsider",
      status: "ACTIVE",
    });
    const session = await db.sessions.create({
      userId: user.id,
      tenantId: "ghost-tenant",
      tokenHash: "irrelevant",
      familyId: "irrelevant",
      csrfHash: "irrelevant",
      expiresAt: new Date(Date.now() + 60_000),
    });
    const token = tokens.signAccessToken({
      sub: user.id,
      tenantId: "ghost-tenant",
      sid: session.id,
      role: "SUPER_ADMIN",
    });
    const { socket, next } = fakeSocket(token);
    await socketAuth(socket, next);
    expect(next).toHaveBeenCalledWith(expect.any(Error));
  });

  it("rejects an unknown session id", async () => {
    const { tokens, socketAuth, reg } = await setup();
    const token = tokens.signAccessToken({
      sub: reg.user.id,
      tenantId: reg.user.tenantId,
      sid: "nonexistent-session",
      role: "SUPER_ADMIN",
    });
    const { socket, next } = fakeSocket(token);
    await socketAuth(socket, next);
    expect(next).toHaveBeenCalledWith(expect.any(Error));
  });
});
