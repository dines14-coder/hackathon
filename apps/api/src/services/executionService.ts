import {
  ExecutionCreateInput,
  ExecutionDTO,
  ExecutionStatus,
  ExecutionTrigger,
  ListResponse,
  PipelineStageDTO,
  StageExecutionDetailDTO,
} from "@premortem/shared";
import { CiRun, ConnectorError } from "@premortem/connectors";
import { ApiError, requireFound } from "../errors";
import { getLogger } from "../logger";
import { EnqueueJob } from "../queue";
import {
  Db,
  ListOptions,
  PipelineExecutionRecord,
  PipelineRecord,
  StageExecutionDetail,
} from "../repos";
import { AuditService } from "./auditService";
import { IntegrationInstance, IntegrationService } from "./integrationService";

export interface ExecutionActor {
  id: string;
  email: string;
  role: string;
}

/** Stage types executed by an external CI provider (GitHub Actions). */
const CI_STAGE_TYPES: PipelineStageDTO["type"][] = [
  "BUILD",
  "UNIT_TEST",
  "INTEGRATION_TEST",
  "CUSTOM_CHECK",
  "POST_DEPLOYMENT_VERIFICATION",
];

/** Terminal states — sync and cancel are no-ops once reached. */
const TERMINAL: ExecutionStatus[] = ["SUCCEEDED", "FAILED", "CANCELLED", "UNKNOWN"];

/**
 * Maximum poll cycles for an execution that stays RUNNING (worker re-polls
 * every 30s ⇒ ~1h window). Exceeding the window marks the execution UNKNOWN
 * — we never fabricate a final result the provider did not report.
 */
export const MAX_SYNC_POLLS = 120;

/**
 * Pipeline execution service (spec Task 4). Execution is external-CI-only:
 * each CI stage dispatches the configured GitHub Actions workflow and the
 * platform tracks the real provider run. Nothing is simulated — statuses
 * come from getRun/listRuns, and stages that cannot be dispatched fail
 * honestly instead of pretending to run.
 */
export class ExecutionService {
  constructor(
    private readonly db: Db,
    private readonly integrations: IntegrationService,
    private readonly audit: AuditService,
    private readonly enqueue?: EnqueueJob,
  ) {}

  async trigger(
    tenantId: string,
    pipelineId: string,
    input: ExecutionCreateInput,
    actor: ExecutionActor,
  ): Promise<ExecutionDTO> {
    const pipeline = requireFound(
      await this.db.pipelines.findByTenantAndId(tenantId, pipelineId),
      "Pipeline not found",
    );
    if (pipeline.status !== "PUBLISHED") {
      throw ApiError.conflict("Only published pipelines can be executed");
    }
    return this.start(tenantId, pipeline, input, "MANUAL", actor);
  }

  /**
   * Webhook-driven auto-trigger (worker path): fires every PUBLISHED pipeline
   * whose trigger matches the event, honoring the optional repo/branch/
   * integrationId filters in the trigger config. Returns null when the event
   * type has no trigger kind — never an error, ingestion must not fail on
   * pipelines that do not match.
   */
  async triggerFromWebhook(
    tenantId: string,
    webhook: {
      eventType: string;
      integrationId: string;
      metadata?: { repo?: string; branch?: string; commitSha?: string };
    },
    actor: ExecutionActor,
  ): Promise<ExecutionDTO[]> {
    const triggerType = webhook.eventType === "push"
      ? "SCM_PUSH"
      : webhook.eventType.startsWith("pull_request")
        ? "SCM_PR"
        : null;
    if (!triggerType) return [];

    const candidates = await this.db.pipelines.list(
      tenantId,
      { skip: 0, limit: 1000 },
      { status: "PUBLISHED" },
    );
    const started: ExecutionDTO[] = [];
    for (const pipeline of candidates.items) {
      const trigger = pipeline.triggers.find((t) => t.type === triggerType);
      if (!trigger) continue;
      const cfg = trigger.config ?? {};
      if (cfg.repo && webhook.metadata?.repo && cfg.repo !== webhook.metadata.repo) continue;
      if (cfg.branch && webhook.metadata?.branch && cfg.branch !== webhook.metadata.branch) continue;
      if (cfg.integrationId && cfg.integrationId !== webhook.integrationId) continue;
      const execution = await this.start(
        tenantId,
        pipeline,
        {
          ref: webhook.metadata?.branch,
          commitSha: webhook.metadata?.commitSha,
        },
        "SCM_WEBHOOK",
        actor,
      );
      started.push(execution);
    }
    return started;
  }

  /**
   * Refreshes every non-terminal stage from the real provider (getRun, or
   * run discovery via listRuns when the dispatch response carried no run id).
   * Terminal executions are returned untouched — sync is idempotent.
   */
  async sync(
    tenantId: string,
    executionId: string,
    opts: { pollCount?: number } = {},
  ): Promise<ExecutionDTO> {
    const record = requireFound(
      await this.db.pipelineExecutions.findByTenantAndId(tenantId, executionId),
      "Execution not found",
    );
    if (TERMINAL.includes(record.status)) return this.toDto(record);

    const pollCount = opts.pollCount ?? 0;
    const details: StageExecutionDetail[] = record.stageDetails.map((d) => ({ ...d }));
    let changed = false;

    for (const detail of details) {
      if (TERMINAL.includes(detail.status)) continue;
      if (!CI_STAGE_TYPES.includes(detail.type) || !detail.provider) continue;
      const repo = str(detail.config?.repo);
      const workflowId = str(detail.config?.workflowId);
      if (!repo || !workflowId) continue;

      try {
        const { instance } = await this.loadProvider(tenantId, detail.provider);
        if (!instance.ci) continue;
        let run: CiRun | null = null;
        if (detail.externalRef?.runId) {
          run = await instance.ci.getRun(repo, detail.externalRef.runId);
        } else {
          // Dispatch was accepted without a run id — discover the real run.
          run = await this.discoverRun(
            instance.ci,
            repo,
            workflowId,
            record.branch ?? "main",
            record.startedAt,
          );
          if (!run) {
            detail.attempts += 1;
            changed = true;
            continue;
          }
        }
        detail.status = run.status as ExecutionStatus;
        detail.externalRef = { provider: detail.provider, repo, runId: run.id, url: run.url };
        if (run.commitSha && !record.commitSha) record.commitSha = run.commitSha;
        if (TERMINAL.includes(run.status as ExecutionStatus)) {
          detail.endedAt = new Date();
          if (run.status === "FAILED") {
            detail.error = `CI run concluded: ${run.conclusion ?? "failure"}`;
          }
        }
        changed = true;
      } catch (err) {
        // Failed external integration must never crash the app — keep the
        // last known status and let the next poll retry.
        getLogger().warn(
          { err: (err as Error).message, executionId, stageId: detail.stageId },
          "execution sync: stage refresh failed (will retry)",
        );
        detail.attempts += 1;
        changed = true;
      }
    }

    const status = aggregateStatus(details.map((d) => d.status));
    const patch: Parameters<typeof this.db.pipelineExecutions.update>[1] = {
      status,
      stageStatuses: Object.fromEntries(details.map((d) => [d.stageId, d.status])),
      stageDetails: details,
      commitSha: record.commitSha,
    };
    if (TERMINAL.includes(status)) {
      patch.endedAt = new Date();
      if (status === "FAILED" && !record.error) {
        patch.error = "One or more stages failed — see stage details";
      }
    } else if (pollCount >= MAX_SYNC_POLLS) {
      // Honest timeout: the provider never reported a final result.
      for (const detail of details) {
        if (!TERMINAL.includes(detail.status)) {
          detail.status = "UNKNOWN";
          detail.error = "Sync window exceeded — verify the provider for the final status";
          detail.endedAt = new Date();
        }
      }
      patch.status = "UNKNOWN";
      patch.stageStatuses = Object.fromEntries(details.map((d) => [d.stageId, d.status]));
      patch.stageDetails = details;
      patch.endedAt = new Date();
      patch.error = "Execution exceeded the sync window without a terminal provider status";
    } else if (changed) {
      patch.updatedAt = new Date();
    }
    await this.db.pipelineExecutions.update(record.id, patch);
    const fresh = requireFound(
      await this.db.pipelineExecutions.findByTenantAndId(tenantId, executionId),
      "Execution not found",
    );
    return this.toDto(fresh);
  }

  async cancel(
    tenantId: string,
    executionId: string,
    actor: ExecutionActor,
  ): Promise<ExecutionDTO> {
    const record = requireFound(
      await this.db.pipelineExecutions.findByTenantAndId(tenantId, executionId),
      "Execution not found",
    );
    if (TERMINAL.includes(record.status)) {
      throw ApiError.conflict("Execution has already finished");
    }

    const details: StageExecutionDetail[] = record.stageDetails.map((d) => ({ ...d }));
    for (const detail of details) {
      if (TERMINAL.includes(detail.status)) continue;
      if (!CI_STAGE_TYPES.includes(detail.type) || !detail.provider) {
        detail.status = "CANCELLED";
        detail.endedAt = new Date();
        continue;
      }
      try {
        const { instance } = await this.loadProvider(tenantId, detail.provider);
        if (instance.ci && detail.externalRef?.runId) {
          await instance.ci.cancelRun(detail.externalRef.repo, detail.externalRef.runId);
        }
        detail.status = "CANCELLED";
        detail.endedAt = new Date();
        if (!detail.externalRef?.runId) {
          detail.error = "No confirmed external run to cancel";
        }
      } catch (err) {
        detail.status = "UNKNOWN";
        detail.error = `Cancellation failed: ${err instanceof Error ? err.message : "unknown error"}`;
        detail.endedAt = new Date();
      }
    }

    const status = aggregateStatus(details.map((d) => d.status));
    await this.db.pipelineExecutions.update(record.id, {
      status,
      stageStatuses: Object.fromEntries(details.map((d) => [d.stageId, d.status])),
      stageDetails: details,
      endedAt: TERMINAL.includes(status) ? new Date() : record.endedAt,
    });
    await this.audit.record(
      tenantId,
      { actorId: actor.id, actorEmail: actor.email },
      {
        action: "execution.cancelled",
        resourceType: "pipeline_execution",
        resourceId: record.id,
        outcome: "SUCCESS",
        metadata: { pipelineId: record.pipelineId, status },
      },
    );
    const fresh = requireFound(
      await this.db.pipelineExecutions.findByTenantAndId(tenantId, executionId),
      "Execution not found",
    );
    return this.toDto(fresh);
  }

  async list(
    tenantId: string,
    pipelineId: string,
    opts: ListOptions,
    filters: { status?: ExecutionStatus },
  ): Promise<ListResponse<ExecutionDTO>> {
    const pipeline = requireFound(
      await this.db.pipelines.findByTenantAndId(tenantId, pipelineId),
      "Pipeline not found",
    );
    const result = await this.db.pipelineExecutions.listByTenant(tenantId, opts, {
      pipelineId: pipeline.id,
      status: filters.status,
    });
    return this.paginate(result, opts);
  }

  async listAll(
    tenantId: string,
    opts: ListOptions,
    filters: { status?: ExecutionStatus; pipelineId?: string },
  ): Promise<ListResponse<ExecutionDTO>> {
    const result = await this.db.pipelineExecutions.listByTenant(tenantId, opts, filters);
    return this.paginate(result, opts);
  }

  async get(tenantId: string, executionId: string): Promise<ExecutionDTO> {
    const record = requireFound(
      await this.db.pipelineExecutions.findByTenantAndId(tenantId, executionId),
      "Execution not found",
    );
    return this.toDto(record);
  }

  // -------------------------------------------------------------------------
  // Internals
  // -------------------------------------------------------------------------

  private async start(
    tenantId: string,
    pipeline: PipelineRecord,
    input: ExecutionCreateInput,
    trigger: ExecutionTrigger,
    actor: ExecutionActor,
  ): Promise<ExecutionDTO> {
    const stages = pipeline.definition.stages;
    const ref = input.ref ?? "main";
    const details: StageExecutionDetail[] = stages.map((s) => ({
      stageId: s.id,
      name: s.name,
      type: s.type,
      provider: s.provider,
      status: "PENDING" as ExecutionStatus,
      attempts: 0,
      startedAt: new Date(),
    }));

    for (const detail of details) {
      const stage = stages.find((s) => s.id === detail.stageId)!;
      const result = await this.dispatchStage(tenantId, stage, ref, input.inputs ?? {}, detail);
      Object.assign(detail, result, { startedAt: detail.startedAt });
    }

    const status = aggregateStatus(details.map((d) => d.status));
    const record = await this.db.pipelineExecutions.create({
      tenantId,
      pipelineId: pipeline.id,
      pipelineVersion: pipeline.version,
      status,
      trigger,
      commitSha: input.commitSha,
      branch: input.ref,
      environmentId: input.environmentId ?? pipeline.environmentId,
      stageStatuses: Object.fromEntries(details.map((d) => [d.stageId, d.status])),
      stageDetails: details,
      error: status === "FAILED" ? "One or more stages failed — see stage details" : undefined,
      startedAt: new Date(),
      endedAt: TERMINAL.includes(status) ? new Date() : undefined,
    });

    await this.audit.record(
      tenantId,
      { actorId: actor.id, actorEmail: actor.email },
      {
        action: "execution.started",
        resourceType: "pipeline_execution",
        resourceId: record.id,
        outcome: "SUCCESS",
        metadata: {
          pipelineId: pipeline.id,
          version: pipeline.version,
          trigger,
          stages: stages.length,
        },
      },
    );

    if (!TERMINAL.includes(status) && this.enqueue) {
      await this.enqueue({
        queue: "ci-events",
        data: { tenantId, executionId: record.id, pollCount: 0 },
      }).catch((err: unknown) => {
        getLogger().warn(
          { err: (err as Error).message, executionId: record.id },
          "ci-events enqueue failed (execution will not auto-sync)",
        );
      });
    }
    return this.get(tenantId, record.id);
  }

  /**
   * Executes a single stage against its real backend. Every branch returns an
   * honest status: dispatched CI stages are RUNNING with the provider's ref
   * (or nothing when the run is not visible yet); unsupported types fail or
   * stay UNKNOWN instead of simulating a result.
   */
  private async dispatchStage(
    tenantId: string,
    stage: PipelineStageDTO,
    ref: string,
    inputs: Record<string, string>,
    base: StageExecutionDetail,
  ): Promise<StageExecutionDetail> {
    try {
      switch (stage.type) {
        case "SCM_CHECKOUT":
          return await this.checkoutStage(tenantId, stage, base);
        case "BUILD":
        case "UNIT_TEST":
        case "INTEGRATION_TEST":
        case "CUSTOM_CHECK":
        case "POST_DEPLOYMENT_VERIFICATION":
          return await this.dispatchCiStage(tenantId, stage, ref, inputs, base);
        case "NOTIFICATION":
          // Platform-internal stage: Phase 2 has no notification connectors,
          // so no external system is involved — the platform records the
          // stage as completed without claiming any provider result.
          return { ...base, status: "SUCCEEDED", endedAt: new Date() };
        default:
          return {
            ...base,
            status: "UNKNOWN",
            error: `Stage type ${stage.type} has no execution backend in Phase 2`,
            endedAt: new Date(),
          };
      }
    } catch (err) {
      return {
        ...base,
        status: "FAILED",
        error: err instanceof Error ? err.message : "unknown error",
        endedAt: new Date(),
      };
    }
  }

  /** SCM checkout: verifies the configured repository actually exists. */
  private async checkoutStage(
    tenantId: string,
    stage: PipelineStageDTO,
    base: StageExecutionDetail,
  ): Promise<StageExecutionDetail> {
    const repo = str(stage.config.repo);
    if (!repo) {
      return this.fail(base, `Stage "${stage.name}" requires config.repo`);
    }
    const provider = stage.provider;
    if (!provider) {
      return this.fail(base, `Stage "${stage.name}" requires an SCM provider`);
    }
    const { instance } = await this.loadProvider(tenantId, provider);
    if (!instance.scm) {
      return this.fail(base, "Provider does not support SCM operations");
    }
    await instance.scm.listBranches(repo);
    return {
      ...base,
      status: "SUCCEEDED",
      attempts: base.attempts + 1,
      externalRef: { provider, repo },
      config: { repo },
      endedAt: new Date(),
    };
  }

  /** CI dispatch: triggers the configured workflow and links the real run. */
  private async dispatchCiStage(
    tenantId: string,
    stage: PipelineStageDTO,
    ref: string,
    inputs: Record<string, string>,
    base: StageExecutionDetail,
  ): Promise<StageExecutionDetail> {
    const repo = str(stage.config.repo);
    const workflowId = str(stage.config.workflowId);
    if (!repo || !workflowId) {
      return this.fail(
        base,
        `Stage "${stage.name}" requires config.repo and config.workflowId to dispatch`,
      );
    }
    const provider = stage.provider;
    if (!provider) {
      return this.fail(base, `Stage "${stage.name}" requires a CI provider`);
    }
    const { instance } = await this.loadProvider(tenantId, provider);
    if (!instance.ci) {
      return this.fail(base, "Provider does not support CI operations");
    }
    const maxAttempts = Math.min(6, Math.max(1, (stage.retryCount ?? 0) + 1));
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const withAttempt = { ...base, attempts: attempt };
      try {
        const result = await instance.ci.triggerWorkflow(repo, workflowId, ref, inputs);
        if (result.runId) {
          return {
            ...withAttempt,
            status: "RUNNING",
            externalRef: { provider, repo, runId: result.runId },
            config: { repo, workflowId, ref },
          };
        }
        // GitHub responds 204 — discover the run that just appeared.
        const discovered = await this.discoverRun(
          instance.ci,
          repo,
          workflowId,
          ref,
          base.startedAt,
        );
        if (discovered) {
          return {
            ...withAttempt,
            status: discovered.status as ExecutionStatus,
            externalRef: { provider, repo, runId: discovered.id, url: discovered.url },
            config: { repo, workflowId, ref },
            endedAt: TERMINAL.includes(discovered.status as ExecutionStatus)
              ? new Date()
              : undefined,
          };
        }
        // Accepted but not yet visible to the API — sync will discover it.
        return {
          ...withAttempt,
          status: "RUNNING",
          externalRef: { provider, repo },
          config: { repo, workflowId, ref },
        };
      } catch (err) {
        if (err instanceof ConnectorError && err.retryable && attempt < maxAttempts) {
          getLogger().warn(
            { stageId: stage.id, attempt, err: err.message },
            "CI dispatch failed, retrying",
          );
          continue;
        }
        return this.fail(withAttempt, err instanceof Error ? err.message : "dispatch failed");
      }
    }
    return this.fail(base, "CI dispatch failed after retries");
  }

  /**
   * Stage definitions reference providers by CONNECTOR id (the same key the
   * publish-time validation uses). At execution time the id resolves to the
   * tenant's enabled integration record of that connector type.
   */
  private async loadProvider(
    tenantId: string,
    connectorId: string,
  ): Promise<IntegrationInstance> {
    const result = await this.db.integrations.list(tenantId, { skip: 0, limit: 1000 }, {});
    const record = result.items.find((r) => r.connectorId === connectorId && r.enabled);
    if (!record) {
      throw ApiError.notFound(`No enabled integration found for connector "${connectorId}"`);
    }
    return this.integrations.loadInstance(tenantId, record.id);
  }

  /**
   * Finds the provider run created by a dispatch when the trigger response
   * carried no run id. Only runs newer than the dispatch are candidates —
   * older runs for the same workflow/branch are never adopted.
   */
  private async discoverRun(
    ci: { listRuns(repo: string, opts?: { branch?: string; status?: string; limit?: number }): Promise<CiRun[]> },
    repo: string,
    workflowId: string,
    branch: string,
    since: Date | undefined,
  ): Promise<CiRun | null> {
    const runs = await ci.listRuns(repo, { branch, limit: 20 });
    const candidates = runs.filter((r) => r.workflowId === Number(workflowId));
    if (candidates.length === 0) return null;
    candidates.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
    const newest = candidates[0];
    if (since && !Number.isNaN(Date.parse(newest.createdAt)) && Date.parse(newest.createdAt) < since.getTime()) {
      return null;
    }
    return newest;
  }

  private fail(base: StageExecutionDetail, error: string): StageExecutionDetail {
    return { ...base, status: "FAILED", error, endedAt: new Date() };
  }

  private paginate(
    result: { items: PipelineExecutionRecord[]; total: number },
    opts: ListOptions,
  ): ListResponse<ExecutionDTO> {
    return {
      items: result.items.map((r) => this.toDto(r)),
      page: Math.floor(opts.skip / opts.limit) + 1,
      pageSize: opts.limit,
      total: result.total,
    };
  }

  private toDto(record: PipelineExecutionRecord): ExecutionDTO {
    const detail = (d: StageExecutionDetail): StageExecutionDetailDTO => ({
      stageId: d.stageId,
      name: d.name,
      type: d.type,
      provider: d.provider,
      status: d.status,
      externalRef: d.externalRef,
      config: d.config,
      attempts: d.attempts,
      error: d.error,
      startedAt: d.startedAt?.toISOString(),
      endedAt: d.endedAt?.toISOString(),
    });
    return {
      id: record.id,
      pipelineId: record.pipelineId,
      pipelineVersion: record.pipelineVersion,
      status: record.status,
      trigger: record.trigger,
      commitSha: record.commitSha,
      branch: record.branch,
      environmentId: record.environmentId,
      externalRef: record.externalRef,
      stageStatuses: record.stageStatuses,
      stageDetails: record.stageDetails.map(detail),
      error: record.error,
      startedAt: record.startedAt?.toISOString(),
      endedAt: record.endedAt?.toISOString(),
      createdAt: record.createdAt.toISOString(),
      updatedAt: record.updatedAt.toISOString(),
    };
  }
}

/**
 * Aggregates stage statuses into the execution status. FAILED dominates,
 * then UNKNOWN (unverifiable), then CANCELLED; SUCCEEDED requires every
 * stage to have succeeded; anything else stays RUNNING.
 */
export function aggregateStatus(statuses: ExecutionStatus[]): ExecutionStatus {
  if (statuses.length === 0) return "UNKNOWN";
  if (statuses.some((s) => s === "FAILED")) return "FAILED";
  if (statuses.some((s) => s === "UNKNOWN")) return "UNKNOWN";
  if (statuses.every((s) => s === "SUCCEEDED" || s === "CANCELLED")) {
    return statuses.some((s) => s === "CANCELLED") ? "CANCELLED" : "SUCCEEDED";
  }
  return "RUNNING";
}

function str(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}
