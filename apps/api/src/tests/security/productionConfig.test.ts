import { describe, expect, it } from "vitest";
import { loadConfig } from "../../config";
import { TEST_MASTER_KEY } from "../helpers/testConfig";

/**
 * Phase 1.1 / 2.1 — production configuration must fail fast on insecure
 * values. Error messages name the offending variable but never embed
 * secret material.
 */
const VALID_PROD: NodeJS.ProcessEnv = {
  NODE_ENV: "production",
  JWT_SECRET: "prod-jwt-secret-0123456789abcdef0123456789abcdef",
  SECRET_ENCRYPTION_KEY: TEST_MASTER_KEY,
  COOKIE_SECURE: "true",
  CORS_ORIGIN: "https://premortem.example.com",
  ADMIN_EMAIL: "admin@example.com",
  ADMIN_PASSWORD: "Str0ng-Password!",
  LOG_LEVEL: "info",
};

describe("production configuration validation", () => {
  it("accepts a fully hardened production configuration", () => {
    const cfg = loadConfig(VALID_PROD);
    expect(cfg.isProduction).toBe(true);
    expect(cfg.COOKIE_SECURE).toBe(true);
    expect(cfg.allowFirstUserRegistration).toBe(false);
  });

  it("accepts BOOTSTRAP_TOKEN as an alternative to ADMIN credentials", () => {
    const env: NodeJS.ProcessEnv = {
      ...VALID_PROD,
      ADMIN_EMAIL: undefined,
      ADMIN_PASSWORD: undefined,
      BOOTSTRAP_TOKEN: "bootstrap-token-0123456789",
    };
    expect(() => loadConfig(env)).not.toThrow();
  });

  it("rejects the development default JWT secret", () => {
    expect(() =>
      loadConfig({ ...VALID_PROD, JWT_SECRET: "dev-only-insecure-jwt-secret-change-me" }),
    ).toThrow(/JWT_SECRET/);
  });

  it("rejects a weak JWT secret shorter than 32 characters", () => {
    expect(() => loadConfig({ ...VALID_PROD, JWT_SECRET: "short-secret" })).toThrow(
      /JWT_SECRET/,
    );
  });

  it("rejects the all-zero development master key", () => {
    expect(() =>
      loadConfig({ ...VALID_PROD, SECRET_ENCRYPTION_KEY: "0".repeat(64) }),
    ).toThrow(/SECRET_ENCRYPTION_KEY/);
  });

  it("rejects COOKIE_SECURE=false in production", () => {
    expect(() => loadConfig({ ...VALID_PROD, COOKIE_SECURE: "false" })).toThrow(
      /COOKIE_SECURE/,
    );
  });

  it("rejects the development CORS origin in production", () => {
    expect(() =>
      loadConfig({ ...VALID_PROD, CORS_ORIGIN: "http://localhost:5173" }),
    ).toThrow(/CORS_ORIGIN/);
  });

  it("rejects wildcard CORS origins in production", () => {
    expect(() => loadConfig({ ...VALID_PROD, CORS_ORIGIN: "*" })).toThrow(/CORS_ORIGIN/);
    expect(() =>
      loadConfig({ ...VALID_PROD, CORS_ORIGIN: "https://good.example.com, *" }),
    ).toThrow(/CORS_ORIGIN/);
  });

  it("rejects a production boot without admin credentials or bootstrap token", () => {
    const env: NodeJS.ProcessEnv = {
      ...VALID_PROD,
      ADMIN_EMAIL: undefined,
      ADMIN_PASSWORD: undefined,
    };
    expect(() => loadConfig(env)).toThrow(/ADMIN_EMAIL|BOOTSTRAP_TOKEN/);
  });

  it("rejects a weak ADMIN_PASSWORD", () => {
    expect(() =>
      loadConfig({ ...VALID_PROD, ADMIN_PASSWORD: "short" }),
    ).toThrow(/ADMIN_PASSWORD/);
  });

  it("rejects ALLOW_FIRST_USER_REGISTRATION=true in production", () => {
    expect(() =>
      loadConfig({ ...VALID_PROD, ALLOW_FIRST_USER_REGISTRATION: "true" }),
    ).toThrow(/ALLOW_FIRST_USER_REGISTRATION/);
  });

  it("never embeds secret values in error messages", () => {
    const secret = "sup3r-s3cret-jwt-value-0123456789abcdef";
    try {
      loadConfig({
        ...VALID_PROD,
        JWT_SECRET: secret,
        SECRET_ENCRYPTION_KEY: TEST_MASTER_KEY,
        COOKIE_SECURE: "false",
      });
      throw new Error("expected loadConfig to throw");
    } catch (err) {
      const message = (err as Error).message;
      expect(message).toContain("COOKIE_SECURE");
      expect(message).not.toContain(secret);
      expect(message).not.toContain(TEST_MASTER_KEY);
      expect(message).not.toContain(VALID_PROD.ADMIN_PASSWORD ?? "");
    }
  });

  it("does not apply production checks in development", () => {
    expect(() =>
      loadConfig({
        NODE_ENV: "development",
        JWT_SECRET: "dev-only-insecure-jwt-secret-change-me",
        SECRET_ENCRYPTION_KEY: "0".repeat(64),
        COOKIE_SECURE: "false",
        CORS_ORIGIN: "http://localhost:5173",
        ALLOW_FIRST_USER_REGISTRATION: "true",
      }),
    ).not.toThrow();
  });
});
