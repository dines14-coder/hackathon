import request from "supertest";
import type { Express } from "express";
import { describe, expect, it } from "vitest";
import { AUTH_LIMITS } from "@premortem/shared";
import { createApp } from "../../app";
import { TokenService } from "../../security/tokens";
import { hashPassword } from "../../security/password";
import { createFakeDb } from "../helpers/fakeDb";
import { testConfig } from "../helpers/testConfig";

/**
 * Phase 1.1 / 2.3-2.4 — sessions are the unit of trust. Revoked sessions and
 * suspended accounts are rejected on every authenticated request (HTTP), and
 * refresh rotation revokes the previous access token immediately.
 */
const PASSWORD = "Passw0rd!Secure1";

const agent = (app: Express) => request.agent(app);

async function bootApp() {
  const db = createFakeDb();
  const config = testConfig();
  const { app } = createApp({
    db,
    config,
    health: { mongo: () => true, redis: async () => true },
  });
  const api = agent(app);
  const reg = await api
    .post("/api/v1/auth/register")
    .send({ name: "Admin User", email: "admin@test.org", password: PASSWORD })
    .expect(201);
  const tokens = new TokenService(config);
  return {
    db,
    app,
    api,
    config,
    tokens,
    accessToken: reg.body.accessToken as string,
    csrfToken: reg.body.csrfToken as string,
  };
}

describe("session enforcement", () => {
  it("rejects a revoked session on authenticated routes", async () => {
    const { db, api, tokens, accessToken } = await bootApp();
    const claims = tokens.verifyAccessToken(accessToken);
    await db.sessions.revoke(claims.sid);
    const res = await api
      .get("/api/v1/me")
      .set("Authorization", `Bearer ${accessToken}`)
      .expect(401);
    expect(res.body.error.code).toBe("UNAUTHORIZED");
  });

  it("rejects an expired session on authenticated routes", async () => {
    const { db, app, tokens } = await bootApp();
    const user = (await db.users.findByEmail("admin@test.org"))!;
    const membership = (await db.memberships.listByUser(user.id))[0];
    // Craft a token bound to an already-expired session record.
    const expired = await db.sessions.create({
      userId: user.id,
      tenantId: membership.tenantId,
      tokenHash: "irrelevant",
      familyId: "irrelevant",
      csrfHash: "irrelevant",
      expiresAt: new Date(Date.now() - 60_000),
    });
    const token = tokens.signAccessToken({
      sub: user.id,
      tenantId: membership.tenantId,
      sid: expired.id,
      role: membership.role,
    });
    const res = await request(app)
      .get("/api/v1/me")
      .set("Authorization", `Bearer ${token}`)
      .expect(401);
    expect(res.body.error.code).toBe("UNAUTHORIZED");
  });

  it("rejects a suspended user on authenticated routes", async () => {
    const { db, app } = await bootApp();
    // Seed a second user and suspend them.
    const tenant = (await db.tenants.findByName("TestOrg"))!;
    const user = await db.users.create({
      email: "victim@test.org",
      passwordHash: await hashPassword(PASSWORD),
      name: "Victim",
      status: "ACTIVE",
    });
    await db.memberships.create({ userId: user.id, tenantId: tenant.id, role: "VIEWER" });

    const victimApi = agent(app);
    const login = await victimApi
      .post("/api/v1/auth/login")
      .send({ email: "victim@test.org", password: PASSWORD })
      .expect(200);
    const token = login.body.accessToken as string;

    await db.users.updateStatus(user.id, "SUSPENDED");

    const res = await victimApi
      .get("/api/v1/me")
      .set("Authorization", `Bearer ${token}`)
      .expect(401);
    expect(res.body.error.code).toBe("UNAUTHORIZED");

    // Login is refused too (uniform message, no account-state leak).
    const relogin = await victimApi
      .post("/api/v1/auth/login")
      .send({ email: "victim@test.org", password: PASSWORD })
      .expect(401);
    expect(relogin.body.error.code).toBe("UNAUTHORIZED");
  });

  it("refresh rotation revokes the previous session immediately", async () => {
    const { db, api, tokens, accessToken, csrfToken } = await bootApp();
    const rotated = await api
      .post("/api/v1/auth/refresh")
      .set("X-CSRF-Token", csrfToken)
      .expect(200);
    expect(rotated.body.accessToken).toBeTruthy();

    // The access token minted before rotation is now invalid: its session
    // was revoked during rotation.
    const res = await api
      .get("/api/v1/me")
      .set("Authorization", `Bearer ${accessToken}`)
      .expect(401);
    expect(res.body.error.code).toBe("UNAUTHORIZED");

    // The new access token works.
    const claims = tokens.verifyAccessToken(rotated.body.accessToken as string);
    const session = await db.sessions.findById(claims.sid);
    expect(session?.revokedAt).toBeUndefined();
  });

  it("logout revokes the session immediately", async () => {
    const { db, api, tokens, accessToken, csrfToken } = await bootApp();
    await api.post("/api/v1/auth/logout").set("X-CSRF-Token", csrfToken).expect(204);
    const res = await api
      .get("/api/v1/me")
      .set("Authorization", `Bearer ${accessToken}`)
      .expect(401);
    expect(res.body.error.code).toBe("UNAUTHORIZED");
    const claims = tokens.verifyAccessToken(accessToken);
    expect((await db.sessions.findById(claims.sid))?.revokedAt).toBeDefined();
  });
});

describe("rate limiting and input validation", () => {
  it("throttles the login endpoint after LOGIN_RATE_MAX_REQUESTS", async () => {
    const db = createFakeDb();
    const { app } = createApp({ db, config: testConfig() });
    const api = agent(app);
    // Dedicated client IP so the shared (per-process) limiter store is not
    // polluted by other tests in this file.
    const ip = { "X-Forwarded-For": "10.99.99.99" };
    // Register first (one loginLimiter hit on /register).
    await api
      .post("/api/v1/auth/register")
      .set(ip)
      .send({ name: "Admin User", email: "admin@test.org", password: PASSWORD })
      .expect(201);
    // Exhaust the login budget with unknown accounts (401, never a 423 lockout).
    for (let i = 0; i < AUTH_LIMITS.LOGIN_RATE_MAX_REQUESTS - 1; i++) {
      await api
        .post("/api/v1/auth/login")
        .set(ip)
        .send({ email: `ghost${i}@test.org`, password: "WrongPass1!" })
        .expect(401);
    }
    const res = await api
      .post("/api/v1/auth/login")
      .set(ip)
      .send({ email: "ghost-final@test.org", password: "WrongPass1!" })
      .expect(429);
    expect(res.body.error.code).toBe("TOO_MANY_REQUESTS");
    // Each login attempt performs a real bcrypt hash (~300ms); under full-suite
    // parallelism the default 5s budget is not enough.
  }, 20000);

  it("rejects a malformed JSON body with 400", async () => {
    const db = createFakeDb();
    const { app } = createApp({ db, config: testConfig() });
    const res = await request(app)
      .post("/api/v1/auth/login")
      .set("Content-Type", "application/json")
      .send("{not-json")
      .expect(400);
    expect(res.body.error.code).toBe("BAD_REQUEST");
  });

  it("rejects an invalid email shape with 400", async () => {
    const db = createFakeDb();
    const { app } = createApp({ db, config: testConfig() });
    const res = await request(app)
      .post("/api/v1/auth/login")
      .send({ email: "not-an-email", password: PASSWORD })
      .expect(400);
    expect(res.body.error.code).toBe("BAD_REQUEST");
  });
});
