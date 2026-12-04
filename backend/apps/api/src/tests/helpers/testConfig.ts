import { loadConfig, AppConfig } from "../../config";

/** Deterministic 64-hex-char (32 byte) master key for AES-256-GCM tests. */
export const TEST_MASTER_KEY =
  "f3a1c9d8e7b605142332415061728394a5b6c7d8e9f0a1b2c3d4e5f60718293a";

/**
 * Test configuration built from the same zod-validated loader as production,
 * so tests exercise the real config surface (JWT TTLs, cookie flags, keys).
 */
export function testConfig(overrides: NodeJS.ProcessEnv = {}): AppConfig {
  return loadConfig({
    NODE_ENV: "test",
    JWT_SECRET: "test-jwt-secret-0123456789abcdef",
    SECRET_ENCRYPTION_KEY: TEST_MASTER_KEY,
    COOKIE_SECURE: "false",
    DEFAULT_TENANT_NAME: "TestOrg",
    LOG_LEVEL: "error",
    // Self-registration of the first user is enabled by default in tests so the
    // legacy setup flow keeps working; individual suites can override to "false"
    // to exercise the locked-down behavior.
    ALLOW_FIRST_USER_REGISTRATION: "true",
    ...overrides,
  });
}
