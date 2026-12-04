import { z } from "zod";

/**
 * Worker environment configuration, validated at startup. The worker shares
 * the API's MongoDB and the AES-256-GCM master key — credentials are decrypted
 * with the SAME SECRET_ENCRYPTION_KEY the API used to encrypt them, so the
 * two services must be configured identically.
 */

/** All-zero 64-hex development key — rejected in production (spec §6 rule 1). */
const DEV_MASTER_KEY = "0".repeat(64);

const envSchema = z.object({
  NODE_ENV: z
    .enum(["development", "test", "production"])
    .default("development"),
  WORKER_PORT: z.coerce.number().int().min(1).max(65535).default(4002),
  REDIS_URL: z.string().default("redis://localhost:6379"),
  MONGODB_URI: z
    .string()
    .default("mongodb://localhost:27017/premortem"),
  /** AES-256-GCM master key: 64 hex characters (32 bytes). Must match the API. */
  SECRET_ENCRYPTION_KEY: z
    .string()
    .regex(/^[0-9a-fA-F]{64}$/, "SECRET_ENCRYPTION_KEY must be 64 hex characters")
    .default(DEV_MASTER_KEY),
  LOG_LEVEL: z
    .enum(["fatal", "error", "warn", "info", "debug", "trace"])
    .default("info"),

  // ---- Phase 6 — observability sweeps (alert rules, dependency checks,
  // notification deliveries). Defaults match the API configuration. ----
  /** Sweep cadence in seconds (min 5s to avoid hot loops). */
  OBSERVABILITY_SWEEP_INTERVAL_SECONDS: z.coerce
    .number()
    .int()
    .min(5)
    .max(3600)
    .default(60),
  /** Log retention in days (TTL boundary computed at ingestion). */
  LOG_RETENTION_DAYS: z.coerce.number().int().min(1).max(3650).default(30),
  /** Monitoring-sample retention in days (TTL boundary). */
  METRIC_RETENTION_DAYS: z.coerce.number().int().min(1).max(3650).default(90),
  /** Dependency-check history retention in days (TTL boundary). */
  DEPENDENCY_CHECK_RETENTION_DAYS: z.coerce.number().int().min(1).max(3650).default(90),
  /** SSRF allowlist for dependency URL checks (comma-separated hostnames). */
  DEPENDENCY_CHECK_ALLOWED_HOSTS: z.string().default("localhost,127.0.0.1"),
  /** Per-check HTTP timeout for dependency URL checks. */
  DEPENDENCY_CHECK_TIMEOUT_MS: z.coerce
    .number()
    .int()
    .min(500)
    .max(60_000)
    .default(10_000),
  /** Optional webhook URL for WEBHOOK notification deliveries. */
  NOTIFICATION_WEBHOOK_URL: z.string().url().optional(),

  // ---- Phase 3 — security notification delivery (email outbox). ----
  /**
   * B7: optional email delivery provider — must match the API's
   * configuration so both sides attempt the same real endpoint.
   */
  NOTIFICATION_PROVIDER_URL: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z.string().url().optional(),
  ),
  NOTIFICATION_PROVIDER_TOKEN: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z.string().min(1).optional(),
  ),
  NOTIFICATION_FROM_EMAIL: z.string().email().default("security@premortem.local"),
  /** B9 retention: terminal notifications older than this are purged. */
  NOTIFICATION_RETENTION_DAYS: z.coerce.number().int().min(1).default(30),
  /** B9 retention: findings last seen before this many days ago are purged. */
  FINDINGS_RETENTION_DAYS: z.coerce.number().int().min(1).default(90),
});

export type WorkerConfig = z.infer<typeof envSchema> & {
  isProduction: boolean;
};

export function loadConfig(env: NodeJS.ProcessEnv = process.env): WorkerConfig {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((i) => `${i.path.join(".")}: ${i.message}`)
      .join("; ");
    throw new Error(`Invalid environment configuration: ${details}`);
  }
  const isProduction = parsed.data.NODE_ENV === "production";
  if (isProduction && parsed.data.SECRET_ENCRYPTION_KEY === DEV_MASTER_KEY) {
    throw new Error(
      "SECRET_ENCRYPTION_KEY must not be the all-zero development key in production",
    );
  }
  return {
    ...parsed.data,
    isProduction,
  };
}
