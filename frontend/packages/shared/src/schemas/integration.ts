import { z } from "zod";
import {
  ConnectorCategory,
  CONNECTOR_CATEGORIES,
  EXECUTION_STATUSES,
  ExecutionStatus,
  ExecutionTrigger,
  PipelineStageType,
  PIPELINE_STAGE_TYPES,
  SCAN_STAGE_TYPES,
  STAGE_AVAILABILITY,
} from "../enums";

/**
 * Phase 2 — integration & pipeline schemas shared by the API (validation),
 * the web client (forms) and the worker (payload contracts).
 */

/** Non-secret connector configuration values (strings only; UI renders per field type). */
export const integrationConfigSchema = z.record(z.string().min(1).max(500), z.string().max(2000));

/** Credential values — handled as secrets: encrypted at rest, never returned. */
export const integrationCredentialSchema = z.record(
  z.string().min(1).max(64),
  z.string().min(1).max(4000),
);

export const integrationCreateSchema = z.object({
  connectorId: z.string().min(1).max(64),
  name: z.string().min(1).max(80),
  category: z.enum(CONNECTOR_CATEGORIES).optional(),
  config: integrationConfigSchema.default({}),
  credentials: integrationCredentialSchema.default({}),
});

export const integrationUpdateSchema = z.object({
  name: z.string().min(1).max(80).optional(),
  config: integrationConfigSchema.optional(),
  credentials: integrationCredentialSchema.optional(),
});

export const integrationQuerySchema = z.object({
  q: z.string().max(200).optional(),
  category: z.enum(CONNECTOR_CATEGORIES).optional(),
  status: z.enum(["NOT_CONFIGURED", "CONNECTED", "CONFIGURATION_ERROR", "DISABLED"]).optional(),
  page: z.coerce.number().int().min(1).optional(),
  pageSize: z.coerce.number().int().min(1).max(100).optional(),
});

export type CreateIntegrationInput = z.infer<typeof integrationCreateSchema>;
export type UpdateIntegrationInput = z.infer<typeof integrationUpdateSchema>;

/** Connection-test outcome (persisted on the integration). */
export interface ConnectionTestResultDTO {
  ok: boolean;
  message: string;
  testedAt: string;
}

/** Public integration DTO — never contains credential values. */
export interface IntegrationDTO {
  id: string;
  connectorId: string;
  connectorName: string;
  name: string;
  category: ConnectorCategory;
  status: "NOT_CONFIGURED" | "CONNECTED" | "CONFIGURATION_ERROR" | "DISABLED";
  capabilities: string[];
  config: Record<string, string>;
  /** True when credentials are stored (values are never exposed). */
  credentialsConfigured: boolean;
  enabled: boolean;
  lastTest?: ConnectionTestResultDTO | null;
  lastError?: string | null;
  createdAt: string;
  updatedAt: string;
}

/** Catalog entry for a registered connector definition. */
export interface ConnectorCatalogEntryDTO {
  id: string;
  name: string;
  category: ConnectorCategory;
  version: string;
  description: string;
  capabilities: string[];
  configFields: {
    key: string;
    label: string;
    type: "text" | "url" | "number" | "select";
    required: boolean;
    placeholder?: string;
    options?: string[];
    help?: string;
    secret?: boolean;
  }[];
  credentialFields: {
    key: string;
    label: string;
    required: boolean;
    help?: string;
  }[];
}

export const pipelineStageConfigSchema = z
  .record(z.string().min(1).max(64), z.unknown())
  .default({});

export const pipelineStageSchema = z.object({
  id: z.string().regex(/^[a-zA-Z0-9_-]{1,40}$/, "stage ids are 1–40 characters of letters, digits, _ or -"),
  name: z.string().min(1).max(80),
  type: z.enum(PIPELINE_STAGE_TYPES),
  /** Connector id that executes this stage (SCM/CI per stage category). */
  provider: z.string().min(1).max(64).optional(),
  config: pipelineStageConfigSchema,
  timeoutSeconds: z.number().int().min(10).max(7200).optional(),
  retryCount: z.number().int().min(0).max(5).optional(),
  onFailure: z.enum(["FAIL_PIPELINE", "CONTINUE", "RETRY"]).optional(),
  environmentId: z.string().min(1).max(64).optional(),
  condition: z.string().max(200).optional(),
  notification: z
    .object({
      on: z.array(z.enum(["SUCCESS", "FAILURE", "ALWAYS"])).min(1),
      channels: z.array(z.string().min(1).max(64)).min(1),
    })
    .optional(),
});

export const pipelineDefinitionSchema = z.object({
  stages: z.array(pipelineStageSchema).min(1).max(100),
  connections: z
    .array(
      z.object({
        from: z.string().min(1).max(40),
        to: z.string().min(1).max(40),
      }),
    )
    .default([]),
});

export const pipelineTriggerSchema = z.object({
  type: z.enum(["MANUAL", "SCM_PUSH", "SCM_PR", "SCHEDULE"]),
  config: z.record(z.string().min(1).max(64), z.string().max(500)).optional(),
});

export const pipelineCreateSchema = z.object({
  name: z.string().min(1).max(80),
  description: z.string().max(500).optional(),
  projectId: z.string().min(1).max(64).optional(),
  environmentId: z.string().min(1).max(64).optional(),
  definition: pipelineDefinitionSchema,
  triggers: z.array(pipelineTriggerSchema).max(10).default([]),
});

export const pipelineUpdateSchema = z.object({
  name: z.string().min(1).max(80).optional(),
  description: z.string().max(500).optional(),
  projectId: z.string().min(1).max(64).optional(),
  environmentId: z.string().min(1).max(64).optional(),
  definition: pipelineDefinitionSchema.optional(),
  triggers: z.array(pipelineTriggerSchema).max(10).optional(),
});

export const pipelineQuerySchema = z.object({
  q: z.string().max(200).optional(),
  status: z.enum(["DRAFT", "PUBLISHED", "ARCHIVED"]).optional(),
  projectId: z.string().min(1).max(64).optional(),
});

export type CreatePipelineInput = z.infer<typeof pipelineCreateSchema>;
export type UpdatePipelineInput = z.infer<typeof pipelineUpdateSchema>;

export interface PipelineStageDTO {
  id: string;
  name: string;
  type: PipelineStageType;
  provider?: string;
  config: Record<string, unknown>;
  timeoutSeconds?: number;
  retryCount?: number;
  onFailure?: "FAIL_PIPELINE" | "CONTINUE" | "RETRY";
  environmentId?: string;
  condition?: string;
  notification?: { on: ("SUCCESS" | "FAILURE" | "ALWAYS")[]; channels: string[] };
}

export interface PipelineDefinitionDTO {
  stages: PipelineStageDTO[];
  connections: { from: string; to: string }[];
}

export interface PipelineDTO {
  id: string;
  tenantId: string;
  name: string;
  description?: string;
  projectId?: string;
  environmentId?: string;
  status: "DRAFT" | "PUBLISHED" | "ARCHIVED";
  version: number;
  definition: PipelineDefinitionDTO;
  triggers: { type: "MANUAL" | "SCM_PUSH" | "SCM_PR" | "SCHEDULE"; config?: Record<string, string> }[];
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface PipelineVersionDTO {
  version: number;
  definition: PipelineDefinitionDTO;
  publishedBy: string;
  publishedAt: string;
}

// ---------------------------------------------------------------------------
// Pipeline graph validation (shared by API publish + web builder preview)
// ---------------------------------------------------------------------------

export interface PipelineValidationIssue {
  code:
    | "duplicate_stage_id"
    | "invalid_connection"
    | "self_connection"
    | "duplicate_connection"
    | "multiple_entry_stages"
    | "circular_dependency"
    | "unreachable_stage"
    | "stage_unavailable"
    | "provider_missing"
    | "provider_wrong_category"
    | "provider_not_enabled"
    | "deployment_repo_missing"
    | "empty_pipeline";
  message: string;
  path: string;
}

/** External category a stage type must be executed by (Phase 2: external CI only). */
export const STAGE_REQUIRED_CATEGORY: Partial<Record<PipelineStageType, ConnectorCategory>> = {
  SCM_CHECKOUT: "SCM",
  BUILD: "CI",
  UNIT_TEST: "CI",
  INTEGRATION_TEST: "CI",
  SAST_SCAN: "SECURITY_SCANNING",
  SCA_SCAN: "SECURITY_SCANNING",
  SECRET_SCAN: "SECURITY_SCANNING",
  CUSTOM_CHECK: "CI",
  PRE_MORTEM_ASSESSMENT: "CI",
  DEPLOYMENT_APPROVAL: "CD",
  DEPLOYMENT: "CD",
  POST_DEPLOYMENT_VERIFICATION: "CI",
  NOTIFICATION: "NOTIFICATIONS",
};

export interface AvailableProvider {
  connectorId: string;
  category: ConnectorCategory;
  enabled: boolean;
}

/**
 * Structural + availability validation of a pipeline definition. When
 * `availableProviders` is supplied, provider existence/category/enabled checks
 * run as well (used at publish time).
 */
export function validatePipelineDefinition(
  definition: {
    stages: {
      id: string;
      name: string;
      type: PipelineStageType;
      provider?: string;
      config?: Record<string, unknown>;
    }[];
    connections: { from: string; to: string }[];
  },
  availableProviders?: AvailableProvider[],
): PipelineValidationIssue[] {
  const issues: PipelineValidationIssue[] = [];
  const stages = definition.stages ?? [];
  const connections = definition.connections ?? [];

  if (stages.length === 0) {
    return [{ code: "empty_pipeline", message: "A pipeline needs at least one stage", path: "stages" }];
  }

  const ids = new Set<string>();
  for (const stage of stages) {
    if (ids.has(stage.id)) {
      issues.push({ code: "duplicate_stage_id", message: `Duplicate stage id "${stage.id}"`, path: `stages.${stage.id}` });
    }
    ids.add(stage.id);
  }

  const seenEdges = new Set<string>();
  const incoming = new Map<string, number>();
  const adjacency = new Map<string, string[]>();
  for (const id of ids) adjacency.set(id, []);
  for (const edge of connections) {
    if (!ids.has(edge.from) || !ids.has(edge.to)) {
      issues.push({ code: "invalid_connection", message: `Connection references an unknown stage (${edge.from} → ${edge.to})`, path: `connections.${edge.from}.${edge.to}` });
      continue;
    }
    if (edge.from === edge.to) {
      issues.push({ code: "self_connection", message: `Stage "${edge.from}" cannot connect to itself`, path: `connections.${edge.from}.${edge.to}` });
      continue;
    }
    const key = `${edge.from}→${edge.to}`;
    if (seenEdges.has(key)) {
      issues.push({ code: "duplicate_connection", message: `Duplicate connection ${edge.from} → ${edge.to}`, path: `connections.${edge.from}.${edge.to}` });
      continue;
    }
    seenEdges.add(key);
    adjacency.get(edge.from)!.push(edge.to);
    incoming.set(edge.to, (incoming.get(edge.to) ?? 0) + 1);
  }

  // Entry stages: exactly one stage with no incoming connections.
  const entries = [...ids].filter((id) => (incoming.get(id) ?? 0) === 0);
  if (entries.length !== 1) {
    issues.push({
      code: "multiple_entry_stages",
      message:
        entries.length === 0
          ? "Every stage has an incoming connection — the graph is a cycle with no entry point"
          : `Expected exactly 1 entry stage (no incoming connections), found ${entries.length}: ${entries.join(", ")}`,
      path: "connections",
    });
  }

  // Cycle detection (DFS with color marking).
  const WHITE = 0, GRAY = 1, BLACK = 2;
  const color = new Map<string, number>();
  for (const id of ids) color.set(id, WHITE);
  let cycleFound = false;
  const visit = (node: string): void => {
    if (cycleFound) return;
    color.set(node, GRAY);
    for (const next of adjacency.get(node) ?? []) {
      if (color.get(next) === GRAY) {
        cycleFound = true;
        issues.push({ code: "circular_dependency", message: `Circular dependency detected involving "${next}"`, path: `connections.*.${next}` });
        return;
      }
      if (color.get(next) === WHITE) visit(next);
    }
    color.set(node, BLACK);
  };
  for (const id of ids) if (color.get(id) === WHITE) visit(id);

  // Reachability from the single entry stage.
  if (entries.length === 1) {
    const reachable = new Set<string>([entries[0]]);
    const stack = [entries[0]];
    while (stack.length > 0) {
      const current = stack.pop()!;
      for (const next of adjacency.get(current) ?? []) {
        if (!reachable.has(next)) {
          reachable.add(next);
          stack.push(next);
        }
      }
    }
    for (const id of ids) {
      if (!reachable.has(id)) {
        issues.push({ code: "unreachable_stage", message: `Stage "${id}" is not reachable from the entry stage`, path: `stages.${id}` });
      }
    }
  }

  // Availability + provider checks.
  const providersById = new Map((availableProviders ?? []).map((p) => [p.connectorId, p]));
  for (const stage of stages) {
    if (!STAGE_AVAILABILITY[stage.type]) {
      issues.push({
        code: "stage_unavailable",
        message: `Stage "${stage.name}" (${stage.type}) has no execution backend yet and cannot be published`,
        path: `stages.${stage.id}.type`,
      });
      continue;
    }
    const required = STAGE_REQUIRED_CATEGORY[stage.type];
    // The release gate (B6) can never evaluate without a repository: the
    // DEPLOYMENT stage must fail at publish time rather than every run.
    if (stage.type === "DEPLOYMENT") {
      const repo = typeof stage.config?.repo === "string" ? stage.config.repo.trim() : "";
      if (!repo) {
        issues.push({
          code: "deployment_repo_missing",
          message: `Stage "${stage.name}" requires config.repo — the security release gate evaluates policies against it`,
          path: `stages.${stage.id}.config.repo`,
        });
      }
    }
    if (
      required === "NOTIFICATIONS" ||
      SCAN_STAGE_TYPES.includes(stage.type) ||
      // The DEPLOYMENT stage is the platform's security release gate (B6):
      // it runs server-side against persisted evidence and performs no
      // external deployment, so it needs no CD connector. A provider, when
      // specified, must still exist and match the CD category.
      stage.type === "DEPLOYMENT"
    ) {
      // Platform-internal stages (status events / the platform's own scan
      // workers / the release gate) may run without a dedicated connector.
      // A provider, when specified, must still exist and match the
      // expected category.
      if (stage.provider && availableProviders) {
        const p = providersById.get(stage.provider);
        if (!p) issues.push({ code: "provider_missing", message: `Provider "${stage.provider}" does not exist`, path: `stages.${stage.id}.provider` });
        else if (p.category !== required) issues.push({ code: "provider_wrong_category", message: `Provider "${stage.provider}" is ${p.category}, expected ${required}`, path: `stages.${stage.id}.provider` });
        else if (!p.enabled) issues.push({ code: "provider_not_enabled", message: `Provider "${stage.provider}" is disabled`, path: `stages.${stage.id}.provider` });
      }
      continue;
    }
    if (!stage.provider) {
      if (availableProviders) {
        issues.push({ code: "provider_missing", message: `Stage "${stage.name}" requires a ${required} provider`, path: `stages.${stage.id}.provider` });
      }
      continue;
    }
    if (availableProviders) {
      const p = providersById.get(stage.provider);
      if (!p) {
        issues.push({ code: "provider_missing", message: `Provider "${stage.provider}" does not exist`, path: `stages.${stage.id}.provider` });
      } else if (p.category !== required) {
        issues.push({ code: "provider_wrong_category", message: `Provider "${stage.provider}" is ${p.category}, expected ${required}`, path: `stages.${stage.id}.provider` });
      } else if (!p.enabled) {
        issues.push({ code: "provider_not_enabled", message: `Provider "${stage.provider}" is disabled`, path: `stages.${stage.id}.provider` });
      }
    }
  }

  return issues;
}

// ---------------------------------------------------------------------------
// Pipeline executions (Phase 2 Task 4 — execution tracking, sync, history)
// ---------------------------------------------------------------------------

/** Manual trigger payload. */
export const executionCreateSchema = z.object({
  ref: z.string().min(1).max(200).optional(),
  commitSha: z.string().min(7).max(64).optional(),
  environmentId: z.string().min(1).max(64).optional(),
  /** Workflow dispatch inputs forwarded to the CI provider. */
  inputs: z.record(z.string().min(1).max(64), z.string().max(2000)).optional(),
});

export type ExecutionCreateInput = z.infer<typeof executionCreateSchema>;

export const executionQuerySchema = z.object({
  status: z.enum(EXECUTION_STATUSES).optional(),
  page: z.coerce.number().int().min(1).optional(),
  pageSize: z.coerce.number().int().min(1).max(100).optional(),
});

/**
 * Reference to the external run executing a stage — real provider data only.
 * Scan stages (B5) reference the platform's own security scan record instead
 * of a CI run; either way the fields are populated from real execution data.
 */
export interface ExecutionExternalRefDTO {
  provider?: string;
  repo?: string;
  runId?: number;
  url?: string;
  /** Security scan record id (SAST_SCAN / SCA_SCAN / SECRET_SCAN stages). */
  scanId?: string;
}

export interface StageExecutionDetailDTO {
  stageId: string;
  name: string;
  type: PipelineStageType;
  provider?: string;
  status: ExecutionStatus;
  externalRef?: ExecutionExternalRefDTO;
  /** Dispatch config snapshot (repo/workflowId/ref) recorded at trigger time. */
  config?: Record<string, unknown>;
  attempts: number;
  error?: string;
  startedAt?: string;
  endedAt?: string;
}

/** Public execution DTO — external refs are real provider runs, never fabricated. */
export interface ExecutionDTO {
  id: string;
  pipelineId: string;
  pipelineVersion: number;
  status: ExecutionStatus;
  trigger: ExecutionTrigger;
  commitSha?: string;
  branch?: string;
  environmentId?: string;
  /** Reference to the PRIMARY external CI execution. */
  externalRef?: ExecutionExternalRefDTO;
  stageStatuses: Record<string, ExecutionStatus>;
  stageDetails: StageExecutionDetailDTO[];
  error?: string;
  startedAt?: string;
  endedAt?: string;
  createdAt: string;
  updatedAt: string;
}
