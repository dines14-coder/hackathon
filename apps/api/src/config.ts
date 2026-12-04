import { z } from "zod";

/**
 * Environment configuration, validated at startup. Every variable has a
 * development default so the API can boot without a .env file; production
 * deployments are validated strictly (see assertProductionSafe below):
 * missing or weak security-critical values fail startup instead of warning.
 */
const DEV_JWT_SECRET = "dev-only-insecure-jwt-secret-change-me";
const DEV_MASTER_KEY = "0".repeat(64);
const DEV_CORS_ORIGIN = "http://localhost:5173";

const optionalSecret = z.preprocess(
  (v) => (v === "" ? undefined : v),
  z.string().min(1).optional(),
);

const envSchema = z.object({
  NODE_ENV: z
    .enum(["development", "test", "production"])
    .default("development"),
  API_PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  MONGODB_URI: z
    .string()
    .default("mongodb://localhost:27017/premortem"),
  REDIS_URL: z.string().default("redis://localhost:6379"),
  JWT_SECRET: z.string().min(16).default(DEV_JWT_SECRET),
  JWT_ACCESS_TTL_MINUTES: z.coerce.number().int().min(1).default(15),
  JWT_REFRESH_TTL_DAYS: z.coerce.number().int().min(1).default(30),
  /** AES-256-GCM master key: 64 hex characters (32 bytes). */
  SECRET_ENCRYPTION_KEY: z
    .string()
    .regex(/^[0-9a-fA-F]{64}$/, "SECRET_ENCRYPTION_KEY must be 64 hex characters")
    .default(DEV_MASTER_KEY),
  CORS_ORIGIN: z.string().default(DEV_CORS_ORIGIN),
  COOKIE_SECURE: z
    .enum(["true", "false"])
    .default("false")
    .transform((v) => v === "true"),
  DEFAULT_TENANT_NAME: z.string().min(1).default("Hemas"),
  ADMIN_EMAIL: optionalSecret.pipe(z.string().email().optional()),
  ADMIN_PASSWORD: optionalSecret,
  /**
   * One-time installation token. In production the first Super Admin can only
   * be created via POST /api/v1/auth/register with this token in the
   * X-Bootstrap-Token header (constant-time compared), or via ADMIN_EMAIL +
   * ADMIN_PASSWORD startup bootstrap. Never log or expose its value.
   */
  BOOTSTRAP_TOKEN: optionalSecret.pipe(z.string().min(16).optional()),
  /**
   * Development-only convenience: allows the first self-registration to
   * become Super Admin when no users exist. Rejected in production.
   */
  ALLOW_FIRST_USER_REGISTRATION: z
    .enum(["true", "false"])
    .default("false")
    .transform((v) => v === "true"),
  LOG_LEVEL: z
    .enum(["fatal", "error", "warn", "info", "debug", "trace"])
    .default("info"),
  // ---- Phase 6 — observability, incidents, dependencies and alerts ----
  /** Log retention in days (TTL boundary computed at ingestion). */
  LOG_RETENTION_DAYS: z.coerce.number().int().min(1).max(3650).default(30),
  /** Monitoring-sample retention in days (TTL boundary). */
  METRIC_RETENTION_DAYS: z.coerce.number().int().min(1).max(3650).default(90),
  /** Dependency-check history retention in days (TTL boundary). */
  DEPENDENCY_CHECK_RETENTION_DAYS: z.coerce.number().int().min(1).max(3650).default(90),
  /**
   * SSRF allowlist for dependency URL checks (comma-separated hostnames).
   * Production deployments must list their real internal/external targets;
   * loopback is additionally allowed outside production.
   */
  DEPENDENCY_CHECK_ALLOWED_HOSTS: z.string().default("localhost,127.0.0.1"),
  /** Per-check HTTP timeout for dependency URL checks. */
  DEPENDENCY_CHECK_TIMEOUT_MS: z.coerce
    .number()
    .int()
    .min(500)
    .max(60_000)
    .default(10_000),
  /** Optional webhook URL for WEBHOOK notification deliveries (Phase 6 alerts). */
  NOTIFICATION_WEBHOOK_URL: optionalSecret.pipe(z.string().url().optional()),
  // ---- Phase 3 — Security Command Center outbox notifications (B7) ----
  /**
   * Optional email delivery provider (B7): an HTTP-webhook endpoint that
   * receives outbox emails (POST with to/from/subject/text). When unset,
   * notifications are still recorded in the outbox and delivery attempts
   * terminate FAILED — they are never faked as delivered.
   */
  NOTIFICATION_PROVIDER_URL: optionalSecret.pipe(z.string().url().optional()),
  /** Optional bearer token sent to the provider — never logged or exposed. */
  NOTIFICATION_PROVIDER_TOKEN: optionalSecret,
  NOTIFICATION_FROM_EMAIL: z.string().email().default("security@premortem.local"),
});

export type AppConfig = z.infer<typeof envSchema> & {
  isProduction: boolean;
  corsOrigins: string[];
  allowFirstUserRegistration: boolean;
};

/** Rejects security-critical production misconfiguration. Never embeds values. */
function assertProductionSafe(cfg: z.infer<typeof envSchema>): void {
  if (cfg.NODE_ENV !== "production") return;
  const problems: string[] = [];
  if (cfg.JWT_SECRET === DEV_JWT_SECRET || cfg.JWT_SECRET.length < 32) {
    problems.push(
      "JWT_SECRET must be a strong secret of at least 32 characters (the development default is rejected)",
    );
  }
  if (cfg.SECRET_ENCRYPTION_KEY === DEV_MASTER_KEY) {
    problems.push(
      "SECRET_ENCRYPTION_KEY must not be the all-zero development key",
    );
  }
  if (!cfg.COOKIE_SECURE) {
    problems.push("COOKIE_SECURE must be true in production (HTTPS required)");
  }
  if (cfg.CORS_ORIGIN === DEV_CORS_ORIGIN || cfg.CORS_ORIGIN.includes("*")) {
    problems.push(
      "CORS_ORIGIN must be an explicit allowlist origin in production (the development default and wildcards are rejected)",
    );
  }
  const hasAdminCredentials = Boolean(cfg.ADMIN_EMAIL && cfg.ADMIN_PASSWORD);
  if (!hasAdminCredentials && !cfg.BOOTSTRAP_TOKEN) {
    problems.push(
      "ADMIN_EMAIL + ADMIN_PASSWORD or BOOTSTRAP_TOKEN is required in production so the installation is never open to unauthenticated registration",
    );
  }
  if (cfg.ADMIN_PASSWORD && cfg.ADMIN_PASSWORD.length < 12) {
    problems.push("ADMIN_PASSWORD must be at least 12 characters");
  }
  if (cfg.ALLOW_FIRST_USER_REGISTRATION) {
    problems.push(
      "ALLOW_FIRST_USER_REGISTRATION is a development-only convenience and must be false in production",
    );
  }
  if (
    cfg.NOTIFICATION_PROVIDER_URL &&
    !cfg.NOTIFICATION_PROVIDER_URL.startsWith("https://")
  ) {
    problems.push(
      "NOTIFICATION_PROVIDER_URL must be an HTTPS endpoint in production",
    );
  }
  if (problems.length > 0) {
    // Variable names only — never their values.
    throw new Error(
      `Invalid environment configuration: ${problems.join("; ")}`,
    );
  }
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((i) => `${i.path.join(".")}: ${i.message}`)
      .join("; ");
    throw new Error(`Invalid environment configuration: ${details}`);
  }
  const cfg = parsed.data;
  assertProductionSafe(cfg);
  return {
    ...cfg,
    isProduction: cfg.NODE_ENV === "production",
    corsOrigins: cfg.CORS_ORIGIN.split(",").map((s) => s.trim()).filter(Boolean),
    allowFirstUserRegistration: cfg.ALLOW_FIRST_USER_REGISTRATION,
  };
}
