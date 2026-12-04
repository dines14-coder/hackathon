import { describe, expect, it } from "vitest";
import { loadConfig } from "./config";

const STRONG_KEY = "ab".repeat(32); // 64 hex chars, not the dev default

describe("worker config", () => {
  it("applies development defaults when no variables are set", () => {
    const cfg = loadConfig({});
    expect(cfg.NODE_ENV).toBe("development");
    expect(cfg.WORKER_PORT).toBe(4002);
    expect(cfg.REDIS_URL).toBe("redis://localhost:6379");
    expect(cfg.MONGODB_URI).toBe("mongodb://localhost:27017/premortem");
    expect(cfg.LOG_LEVEL).toBe("info");
    expect(cfg.isProduction).toBe(false);
  });

  it("coerces numeric ports and flags production", () => {
    const cfg = loadConfig({
      NODE_ENV: "production",
      WORKER_PORT: "4123",
      SECRET_ENCRYPTION_KEY: STRONG_KEY,
    });
    expect(cfg.WORKER_PORT).toBe(4123);
    expect(cfg.isProduction).toBe(true);
  });

  it("rejects invalid configuration", () => {
    expect(() => loadConfig({ WORKER_PORT: "99999" })).toThrow(/WORKER_PORT/);
    expect(() => loadConfig({ LOG_LEVEL: "verbose" })).toThrow(/LOG_LEVEL/);
    expect(() => loadConfig({ SECRET_ENCRYPTION_KEY: "short" })).toThrow(
      /SECRET_ENCRYPTION_KEY/,
    );
  });

  it("fail-fast: rejects the development key in production", () => {
    expect(() =>
      loadConfig({ NODE_ENV: "production", SECRET_ENCRYPTION_KEY: "0".repeat(64) }),
    ).toThrow(/SECRET_ENCRYPTION_KEY/);
  });
});
