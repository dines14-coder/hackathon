import { z } from "zod";
import {
  ALERT_OPERATORS,
  ALERT_SEVERITIES,
  ALERT_STATUSES,
  DEPENDENCY_KINDS,
  EVIDENCE_KINDS,
  HEALTH_STATUSES,
  INCIDENT_PRIORITIES,
  INCIDENT_SEVERITIES,
  INCIDENT_SOURCES,
  INCIDENT_STATUSES,
  LOG_SEVERITIES,
  MONITORING_METRICS,
  MONITORING_SOURCES,
  NOTIFICATION_CHANNELS,
  ROOT_CAUSE_TYPES,
} from "../enums";

/**
 * Phase 6 (Observability & Incidents) request schemas. Every schema is
 * validated at the API boundary; ingestion schemas bound batch sizes so a
 * single request can never blow past the payload limits.
 */

// ---------------------------------------------------------------------------
// Module 1 — Application monitoring
// ---------------------------------------------------------------------------

export const monitoringEventSchema = z.object({
  projectId: z.string().min(1).max(64),
  environmentId: z.string().min(1).max(64).optional(),
  service: z.string().min(1).max(100),
  metric: z.enum(MONITORING_METRICS),
  value: z.number().finite(),
  unit: z.string().min(1).max(20).optional(),
  tags: z.record(z.string().max(200), z.string().max(200)).optional(),
  occurredAt: z.coerce.date().optional(),
});

export const monitoringIngestSchema = z.object({
  source: z.enum(MONITORING_SOURCES).default("PUSH"),
  events: z.array(monitoringEventSchema).min(1).max(200),
});

export const monitoringQuerySchema = z.object({
  projectId: z.string().min(1).max(64).optional(),
  environmentId: z.string().min(1).max(64).optional(),
  service: z.string().min(1).max(100).optional(),
  metric: z.enum(MONITORING_METRICS).optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
});

export const healthQuerySchema = z.object({
  projectId: z.string().min(1).max(64).optional(),
  environmentId: z.string().min(1).max(64).optional(),
  service: z.string().min(1).max(100).optional(),
  status: z.enum(HEALTH_STATUSES).optional(),
});

// ---------------------------------------------------------------------------
// Module 2 — Centralized logs
// ---------------------------------------------------------------------------

export const logEntrySchema = z.object({
  projectId: z.string().min(1).max(64),
  environmentId: z.string().min(1).max(64).optional(),
  service: z.string().min(1).max(100),
  severity: z.enum(LOG_SEVERITIES),
  message: z.string().min(1).max(4000),
  timestamp: z.coerce.date().optional(),
  /** Structured, non-sensitive fields — values are redacted server-side. */
  fields: z.record(z.string().max(200), z.unknown()).optional(),
  requestId: z.string().min(1).max(200).optional(),
  correlationId: z.string().min(1).max(200).optional(),
});

export const logIngestSchema = z.object({
  source: z.string().min(1).max(50).default("PUSH"),
  logs: z.array(logEntrySchema).min(1).max(100),
});

export const logQuerySchema = z.object({
  projectId: z.string().min(1).max(64).optional(),
  environmentId: z.string().min(1).max(64).optional(),
  service: z.string().min(1).max(100).optional(),
  severity: z.enum(LOG_SEVERITIES).optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  requestId: z.string().min(1).max(200).optional(),
  correlationId: z.string().min(1).max(200).optional(),
  q: z.string().trim().max(200).optional(),
});

// ---------------------------------------------------------------------------
// Module 3 — Incident management
// ---------------------------------------------------------------------------

export const incidentCreateSchema = z.object({
  title: z.string().min(3).max(200),
  description: z.string().max(4000).optional(),
  severity: z.enum(INCIDENT_SEVERITIES),
  priority: z.enum(INCIDENT_PRIORITIES).default("P3"),
  projectId: z.string().min(1).max(64).optional(),
  environmentId: z.string().min(1).max(64).optional(),
  assigneeId: z.string().min(1).max(64).optional(),
});

export const incidentUpdateSchema = z
  .object({
    status: z.enum(INCIDENT_STATUSES).optional(),
    priority: z.enum(INCIDENT_PRIORITIES).optional(),
    severity: z.enum(INCIDENT_SEVERITIES).optional(),
    assigneeId: z.string().min(1).max(64).optional(),
    description: z.string().max(4000).optional(),
  })
  .refine((v) => Object.keys(v).length > 0, "At least one field is required");

export const incidentQuerySchema = z.object({
  projectId: z.string().min(1).max(64).optional(),
  status: z.enum(INCIDENT_STATUSES).optional(),
  severity: z.enum(INCIDENT_SEVERITIES).optional(),
  source: z.enum(INCIDENT_SOURCES).optional(),
  q: z.string().trim().max(200).optional(),
});

export const incidentCommentSchema = z.object({
  body: z.string().min(1).max(4000),
});

export const rootCauseSchema = z.object({
  title: z.string().min(3).max(200),
  description: z.string().min(1).max(4000),
  /** HYPOTHESIS until evidence confirms it — the UI must render the difference. */
  type: z.enum(ROOT_CAUSE_TYPES).default("HYPOTHESIS"),
  evidence: z
    .array(
      z.object({
        kind: z.enum(EVIDENCE_KINDS),
        refId: z.string().min(1).max(64),
        summary: z.string().max(500).optional(),
      }),
    )
    .max(20)
    .default([]),
});

export const rootCauseUpdateSchema = z.object({
  type: z.enum(ROOT_CAUSE_TYPES).optional(),
  description: z.string().min(1).max(4000).optional(),
  title: z.string().min(3).max(200).optional(),
});

export const incidentEvidenceSchema = z.object({
  kind: z.enum(EVIDENCE_KINDS),
  refId: z.string().min(1).max(64),
  summary: z.string().max(500).optional(),
});

// ---------------------------------------------------------------------------
// Module 4 — Dependency health
// ---------------------------------------------------------------------------

export const dependencyCreateSchema = z
  .object({
    name: z.string().min(1).max(100),
    kind: z.enum(DEPENDENCY_KINDS),
    /** Required for INTERNAL_API / EXTERNAL_ENDPOINT — SSRF-validated. */
    url: z.string().url().max(500).optional(),
    /** Optional display host (not used for checks when url is present). */
    host: z.string().max(200).optional(),
    projectId: z.string().min(1).max(64).optional(),
    environmentId: z.string().min(1).max(64).optional(),
    /** JOB/INTEGRATION dependencies must reference an existing integration. */
    integrationId: z.string().min(1).max(64).optional(),
    /** Impact relationships: ids of dependencies that depend on this one. */
    dependsOn: z.array(z.string().min(1).max(64)).max(20).default([]),
    checkConfig: z
      .object({
        method: z.enum(["GET", "POST"]).default("GET"),
        expectedStatus: z.number().int().min(100).max(599).default(200),
        timeoutMs: z.number().int().min(500).max(30_000).default(10_000),
      })
      .optional(),
  })
  .refine(
    (v) =>
      (v.kind === "INTERNAL_API" || v.kind === "EXTERNAL_ENDPOINT") ===
      Boolean(v.url),
    "url is required for INTERNAL_API and EXTERNAL_ENDPOINT dependencies and forbidden for other kinds",
  );

export const dependencyUpdateSchema = dependencyCreateSchema
  .innerType()
  .extend({ enabled: z.boolean().optional() })
  .partial()
  .refine((v) => Object.keys(v).length > 0, "At least one field is required");

export const dependencyQuerySchema = z.object({
  projectId: z.string().min(1).max(64).optional(),
  kind: z.enum(DEPENDENCY_KINDS).optional(),
  status: z.enum(HEALTH_STATUSES).optional(),
});

export const checkQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

// ---------------------------------------------------------------------------
// Module 6 — Alerts and notifications
// ---------------------------------------------------------------------------

export const alertRuleCreateSchema = z.object({
  name: z.string().min(1).max(100),
  description: z.string().max(500).optional(),
  projectId: z.string().min(1).max(64).optional(),
  environmentId: z.string().min(1).max(64).optional(),
  metric: z.enum(MONITORING_METRICS),
  operator: z.enum(ALERT_OPERATORS),
  threshold: z.number().finite(),
  /** Evaluation window over ingested monitoring events. */
  windowSeconds: z.number().int().min(30).max(86_400).default(300),
  severity: z.enum(ALERT_SEVERITIES),
  enabled: z.boolean().default(true),
  /** Automatically open an incident when the alert starts firing. */
  autoCreateIncident: z.boolean().default(false),
  notificationChannels: z.array(z.enum(NOTIFICATION_CHANNELS)).max(5).default([]),
});

export const alertRuleUpdateSchema = alertRuleCreateSchema.partial().refine(
  (v) => Object.keys(v).length > 0,
  "At least one field is required",
);

export const alertQuerySchema = z.object({
  projectId: z.string().min(1).max(64).optional(),
  ruleId: z.string().min(1).max(64).optional(),
  status: z.enum(ALERT_STATUSES).optional(),
  severity: z.enum(ALERT_SEVERITIES).optional(),
  includeResolved: z
    .enum(["true", "false"])
    .default("false")
    .transform((v) => v === "true"),
});

export const alertSuppressSchema = z.object({
  durationSeconds: z.number().int().min(60).max(604_800),
});

export const alertAcknowledgeSchema = z.object({
  note: z.string().max(500).optional(),
});
