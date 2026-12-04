import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "../../app";
import { Db } from "../../repos";
import { AuthService, INSTALLATION_KEY } from "../../services/authService";
import { AuditService } from "../../services/auditService";
import { TokenService } from "../../security/tokens";
import { createFakeDb } from "../helpers/fakeDb";
import { TEST_MASTER_KEY, testConfig } from "../helpers/testConfig";

/**
 * Phase 1.1 / 2.2 — the installation gate. The first Super Admin can only be
 * created when the install is explicitly open: BOOTSTRAP_TOKEN (constant-time
 * compared) in production, or the dev-only flag elsewhere. The claim is
 * atomic, so concurrent registrations cannot mint two administrators, and a
 * failed setup releases the claim for retry.
 */
const PASSWORD = "Passw0rd!Secure1";
const BOOTSTRAP = "bootstrap-token-0123456789";

const prodConfig = () =>
  testConfig({
    NODE_ENV: "production",
    JWT_SECRET: "prod-jwt-secret-0123456789abcdef0123456789abcdef",
    SECRET_ENCRYPTION_KEY: TEST_MASTER_KEY,
    COOKIE_SECURE: "true",
    CORS_ORIGIN: "https://premortem.example.com",
    BOOTSTRAP_TOKEN: BOOTSTRAP,
    ALLOW_FIRST_USER_REGISTRATION: "false",
  });

const setup = (config = testConfig(), db: Db = createFakeDb()) => {
  const tokens = new TokenService(config);
  const audit = new AuditService(db);
  const auth = new AuthService(db, tokens, config, audit);
  return { db, tokens, audit, auth, config };
};

describe("installation gate", () => {
  it("rejects self-registration in production without a bootstrap token", async () => {
    const { auth } = setup(prodConfig());
    await expect(
      auth.registerFirstUser({ name: "A", email: "a@test.org", password: PASSWORD }),
    ).rejects.toMatchObject({ status: 403, code: "FORBIDDEN" });
  });

  it("rejects a wrong bootstrap token in production", async () => {
    const { auth } = setup(prodConfig());
    await expect(
      auth.registerFirstUser(
        { name: "A", email: "a@test.org", password: PASSWORD },
        "wrong-bootstrap-token",
      ),
    ).rejects.toMatchObject({ status: 403, code: "FORBIDDEN" });
  });

  it("creates the Super Admin with the correct bootstrap token in production", async () => {
    const { db, auth } = setup(prodConfig());
    const result = await auth.registerFirstUser(
      { name: "Admin User", email: "admin@test.org", password: PASSWORD },
      BOOTSTRAP,
    );
    expect(result.user.role).toBe("SUPER_ADMIN");
    expect(await db.users.countDocuments()).toBe(1);
    // The installation claim is persisted.
    expect(await db.systemState.get(INSTALLATION_KEY)).not.toBeNull();
  });

  it("rejects registration once the installation is complete", async () => {
    const { db, auth } = setup(prodConfig());
    await auth.registerFirstUser(
      { name: "Admin User", email: "admin@test.org", password: PASSWORD },
      BOOTSTRAP,
    );
    await expect(
      auth.registerFirstUser(
        { name: "Other", email: "other@test.org", password: PASSWORD },
        BOOTSTRAP,
      ),
    ).rejects.toMatchObject({ status: 403, code: "FORBIDDEN" });
    expect(await db.users.countDocuments()).toBe(1);
  });

  it("rejects a bootstrap token on an install completed by ADMIN_* bootstrap", async () => {
    const { db, auth } = setup(prodConfig());
    // Simulate an installation completed via the ADMIN_* startup path.
    await db.systemState.claim(INSTALLATION_KEY, new Date().toISOString());
    await expect(
      auth.registerFirstUser(
        { name: "A", email: "a@test.org", password: PASSWORD },
        BOOTSTRAP,
      ),
    ).rejects.toMatchObject({
      status: 403,
      message: "Installation has already been completed.",
    });
  });

  it("honors ALLOW_FIRST_USER_REGISTRATION=false outside production", async () => {
    const { auth } = setup(testConfig({ ALLOW_FIRST_USER_REGISTRATION: "false" }));
    await expect(
      auth.registerFirstUser({ name: "A", email: "a@test.org", password: PASSWORD }),
    ).rejects.toMatchObject({ status: 403, code: "FORBIDDEN" });
  });

  it("is atomic: concurrent registrations produce exactly one Super Admin", async () => {
    const { db, auth } = setup();
    const results = await Promise.allSettled([
      auth.registerFirstUser({ name: "Admin A", email: "a@test.org", password: PASSWORD }),
      auth.registerFirstUser({ name: "Admin B", email: "b@test.org", password: PASSWORD }),
      auth.registerFirstUser({ name: "Admin C", email: "c@test.org", password: PASSWORD }),
    ]);
    const fulfilled = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter((r) => r.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(2);
    expect(await db.users.countDocuments()).toBe(1);
    const winner = fulfilled[0].status === "fulfilled" ? fulfilled[0].value : null;
    expect(winner?.user.role).toBe("SUPER_ADMIN");
  });

  it("releases the installation claim when setup fails mid-flight", async () => {
    const base = createFakeDb();
    // Force a failure inside setup: user creation blows up after the claim.
    const db: Db = {
      ...base,
      users: {
        ...base.users,
        create: async () => {
          throw new Error("boom");
        },
      },
    };
    const { auth } = setup(prodConfig(), db);
    await expect(
      auth.registerFirstUser(
        { name: "Admin User", email: "admin@test.org", password: PASSWORD },
        BOOTSTRAP,
      ),
    ).rejects.toThrow("boom");
    // The claim must be released so installation can be retried.
    expect(await db.systemState.get(INSTALLATION_KEY)).toBeNull();
    expect(await db.users.countDocuments()).toBe(0);
  });
});

describe("registration route gate", () => {
  it("accepts the bootstrap token via the X-Bootstrap-Token header (production)", async () => {
    const db = createFakeDb();
    const config = prodConfig();
    const { app } = createApp({ db, config });
    const res = await request(app)
      .post("/api/v1/auth/register")
      .set("X-Bootstrap-Token", BOOTSTRAP)
      .send({ name: "Admin User", email: "admin@test.org", password: PASSWORD })
      .expect(201);
    expect(res.body.user.role).toBe("SUPER_ADMIN");
    // Secure flag is set because the production config enables it.
    const cookie = String(
      (res.headers["set-cookie"] as unknown as string[] | undefined)?.[0] ?? "",
    );
    expect(cookie).toContain("Secure");
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("SameSite=Lax");
  });

  it("returns 403 without the header (production)", async () => {
    const db = createFakeDb();
    const { app } = createApp({ db, config: prodConfig() });
    const res = await request(app)
      .post("/api/v1/auth/register")
      .send({ name: "Admin User", email: "admin@test.org", password: PASSWORD })
      .expect(403);
    expect(res.body.error.code).toBe("FORBIDDEN");
  });
});
