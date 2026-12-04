import {
  evaluateConditionString,
  ExecutionCreateInput,
  ExecutionDTO,
  ExecutionStatus,
  ExecutionTrigger,
  ListResponse,
  PipelineDefinitionDTO,
  PipelineStageDTO,
  SCAN_STAGE_TYPES,
  ScannerKind,
  ScanStatus,
  StageExecutionDetailDTO,
  TERMINAL_SCAN_STATUSES,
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
import { SecurityScanService } from "./securityScanService";
import { SecurityPolicyService } from "./securityPolicyService";
import { SecurityNotificationService } from "./notificationService";

export interface ExecutionActor {
  id: string;
  email: string;
  role: string;
}

const SYSTEM_ACTOR: ExecutionActor = {
  id: "system",
  email: "system@premortem.local",
  role: "SYSTEM",
};

/** Stage types executed by an external CI provider (GitHub Actions). */
const CI_STAGE_TYPES: PipelineStageDTO["type"][] = [
  "BUILD",
  "UNIT_TEST",
  "INTEGRATION_TEST",
  "CUSTOM_CHECK",
  "POST_DEPLOYMENT_VERIFICATION",
];

/**
 * Scanner backing each security pipeline stage (B5). Scan stages are
 * platform-internal: dispatch requests a scan from the Security Command
 * Center and the platform's isolated scan workers run the real scanner.
 */
const SCAN_STAGE_SCANNERS: Record<"SAST_SCAN" | "SCA_SCAN" | "SECRET_SCAN", ScannerKind> = {
  SAST_SCAN: "SEMGREP_SAST",
  SCA_SCAN: "TRIVY",
  SECRET_SCAN: "GITLEAKS",
};

/** Execution-level terminal states — sync and cancel are no-ops once reached. */
export const TERMINAL_EXECUTION_STATUSES: ExecutionStatus[] = [
  "SUCCEEDED",
  "FAILED",
  "CANCELLED",
  "UNKNOWN",
];

/** Stage-level terminal states (SKIPPED never transitions again). */
const STAGE_TERMINAL: ExecutionStatus[] = [
  "SUCCEEDED",
  "FAILED",
  "CANCELLED",
  "UNKNOWN",
  "SKIPPED",
];

const NON_TERMINAL: ExecutionStatus[] = ["PENDING", "RUNNING", "CANCELLING"];

/**
 * Maximum poll cycles for an execution that stays RUNNING (worker re-polls
 * every 30s ⇒ ~1h window). Exceeding the window marks the execution UNKNOWN
 * — we never fabricate a final result the provider did not report.
 */
export const MAX_SYNC_POLLS = 120;

/** Bounded recovery: how many times a stale execution may be re-queued. */
export const MAX_RECOVERY_ATTEMPTS = 3;

/**
 * Cancellation reconciliation windows (A3). A requested cancellation is only
 * reflected as CANCELLED when the provider confirms it — or when no remote
 * run was ever observable within the discovery window.
 */
export const CANCEL_DISCOVERY_WINDOW_MS = 10 * 60 * 1000;
export const CANCEL_CONFIRM_WINDOW_MS = 30 * 60 * 1000;

/**
 * Pipeline execution service (spec Task 4 + Phase 2 stabilization A1/A3).
 *
 * Orchestration model: stage dispatch is driven by the pipeline DAG, not by
 * definition order. At trigger time every stage whose prerequisites are
 * already satisfied is dispatched; stages that depend on async CI stages are
 * dispatched later, during sync, once their prerequisites reach the required
 * terminal state. Parallel branches dispatch independently; failed
 * prerequisites block downstream stages (SKIPPED) unless the prerequisite
 * stage opts out with onFailure=CONTINUE.
 *
 * Execution is external-CI-first: each CI stage dispatches the configured
 * GitHub Actions workflow and the platform tracks the real provider run.
 * Security scan stages dispatch to the platform's own scan workers via the
 * Security Command Center (B5). The DEPLOYMENT stage is the platform's
 * security release gate (B6): it evaluates every applicable policy
 * server-side and only a PASS lets the stage succeed — the gate never
 * performs or claims a deployment. Nothing is simulated — statuses come from
 * getRun/listRuns, real scan records, or deterministic policy evaluation.
 */
export class ExecutionService {
  constructor(
    private readonly db: Db,
    private readonly integrations: IntegrationService,
    private readonly audit: AuditService,
    private readonly securityScans: SecurityScanService,
    private readonly securityPolicies: SecurityPolicyService,
    private readonly enqueue?: EnqueueJob,
    private readonly notifications?: SecurityNotificationService,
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
   *
   * Idempotency (A2.5): one execution per pipeline per source webhook event.
   * The check-then-create race is closed by the unique (tenantId, pipelineId,
   * sourceEventId) index — a duplicate-key error is treated as "already
   * started", never as a failure.
   */
  async triggerFromWebhook(
    tenantId: string,
    webhook: {
      eventType: string;
      integrationId: string;
      metadata?: { repo?: string; branch?: string; commitSha?: string };
      sourceEventId?: string;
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
      if (webhook.sourceEventId) {
        const exists = await this.db.pipelineExecutions.existsBySourceEvent(
          tenantId,
          webhook.sourceEventId,
          pipeline.id,
        );
        if (exists) continue;
      }
      try {
        const execution = await this.start(
          tenantId,
          pipeline,
          {
            ref: webhook.metadata?.branch,
            commitSha: webhook.metadata?.commitSha,
          },
          "SCM_WEBHOOK",
          actor,
          webhook.sourceEventId,
        );
        started.push(execution);
      } catch (err) {
        if (isDuplicateKeyError(err)) continue; // index race — already started
        throw err;
      }
    }
    return started;
  }

  /**
   * Refreshes every non-terminal stage from the real provider (getRun, or
   * run discovery via listRuns when the dispatch response carried no run id),
   * reconciles requested cancellations against the provider's confirmed
   * state, dispatches any stages whose prerequisites just completed, and
   * enforces configured stage timeouts and auto-retries. Terminal executions
   * are returned untouched — sync is idempotent.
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
    if (TERMINAL_EXECUTION_STATUSES.includes(record.status)) return this.toDto(record);

    const pollCount = opts.pollCount ?? 0;
    const now = new Date();
    const definition = definitionOf(record);
    const stagesById = new Map(definition.stages.map((s) => [s.id, s]));
    const details: StageExecutionDetail[] = record.stageDetails.map((d) => ({ ...d }));

    for (const detail of details) {
      const stage = stagesById.get(detail.stageId);
      if (!stage) continue;
      if (detail.status === "RUNNING") {
        await this.refreshRunningStage(tenantId, detail, stage, record, now);
      } else if (detail.status === "CANCELLING") {
        await this.reconcileCancellation(tenantId, detail, record, now);
      }
    }

    await this.db.pipelineExecutions.update(record.id, {
      stageDetails: details,
      commitSha: record.commitSha,
    });

    // Aggregate the refreshed stage states (persists terminal transitions +
    // audit trail) — advance() only persists when a stage was dispatched, so
    // aggregation must happen here for provider-driven transitions.
    const afterRefresh = requireFound(
      await this.db.pipelineExecutions.findByTenantAndId(tenantId, executionId),
      "Execution not found",
    );
    await this.persistProgress(afterRefresh);

    // Deferred dispatch: stages whose prerequisites just completed.
    let fresh = await this.advance(tenantId, executionId);

    if (!TERMINAL_EXECUTION_STATUSES.includes(fresh.status) && pollCount >= MAX_SYNC_POLLS) {
      // Honest timeout: the provider never reported a final result.
      const d = fresh.stageDetails.map((x) => ({ ...x }));
      for (const detail of d) {
        if (!STAGE_TERMINAL.includes(detail.status)) {
          detail.status = "UNKNOWN";
          detail.error = "Sync window exceeded — verify the provider for the final status";
          detail.endedAt = now;
        }
      }
      await this.db.pipelineExecutions.update(fresh.id, {
        status: "UNKNOWN",
        stageStatuses: Object.fromEntries(d.map((x) => [x.stageId, x.status])),
        stageDetails: d,
        endedAt: now,
        error: "Execution exceeded the sync window without a terminal provider status",
      });
      fresh = requireFound(
        await this.db.pipelineExecutions.findByTenantAndId(tenantId, executionId),
        "Execution not found",
      );
      return this.toDto(fresh);
    }

    if (TERMINAL_EXECUTION_STATUSES.includes(fresh.status) && !fresh.endedAt) {
      await this.db.pipelineExecutions.update(fresh.id, { endedAt: now });
    }
    fresh = requireFound(
      await this.db.pipelineExecutions.findByTenantAndId(tenantId, executionId),
      "Execution not found",
    );
    return this.toDto(fresh);
  }

  /**
   * Requests cancellation from the real provider for every in-flight external
   * stage. Stages with no observable external work are cancelled locally.
   * The execution moves to CANCELLING — it becomes CANCELLED only once the
   * provider confirms (or the reconciliation windows are exhausted). A remote
   * run is NEVER marked cancelled on the say-so of the request alone (A3).
   */
  async cancel(
    tenantId: string,
    executionId: string,
    actor: ExecutionActor,
  ): Promise<ExecutionDTO> {
    const record = requireFound(
      await this.db.pipelineExecutions.findByTenantAndId(tenantId, executionId),
      "Execution not found",
    );
    if (TERMINAL_EXECUTION_STATUSES.includes(record.status)) {
      throw ApiError.conflict("Execution has already finished");
    }
    if (record.cancelRequestedAt || record.status === "CANCELLING") {
      throw ApiError.conflict("Cancellation already requested");
    }

    const now = new Date();
    const definition = definitionOf(record);
    const details: StageExecutionDetail[] = record.stageDetails.map((d) => ({ ...d }));

    for (const detail of details) {
      if (STAGE_TERMINAL.includes(detail.status)) continue;
      if (SCAN_STAGE_TYPES.includes(detail.type)) {
        if (!detail.dispatchedAt) {
          // Nothing was requested yet — cancelling locally is exact.
          detail.status = "CANCELLED";
          detail.endedAt = now;
        } else {
          // No scan-cancel backend exists (B5): the scan keeps running to
          // its terminal state and the stage stays CANCELLING until sync
          // observes it. A scan result is never overwritten by a request.
          detail.status = "CANCELLING";
          detail.cancelRequestedAt = now;
          detail.error = "Scan cancellation is not supported — the stage resolves when the scan reaches a terminal state";
        }
        continue;
      }
      if (!CI_STAGE_TYPES.includes(detail.type) || !detail.provider || !detail.dispatchedAt) {
        // Nothing external was dispatched — cancelling locally is exact.
        detail.status = "CANCELLED";
        detail.endedAt = now;
        continue;
      }
      const repo = str(detail.config?.repo);
      const workflowId = str(detail.config?.workflowId);
      if (!repo || !workflowId) {
        detail.status = "CANCELLED";
        detail.error = "Stage has no provider configuration — cancelled locally";
        detail.endedAt = now;
        continue;
      }
      try {
        const { instance } = await this.loadProvider(tenantId, detail.provider);
        if (!instance.ci) {
          detail.status = "CANCELLED";
          detail.error = "Provider does not support CI operations";
          detail.endedAt = now;
          continue;
        }
        let runId = detail.externalRef?.runId;
        if (!runId) {
          // Delayed run discovery: the dispatch response carried no run id.
          const run = await this.discoverRun(
            instance.ci,
            repo,
            workflowId,
            record.branch ?? "main",
            detail.dispatchedAt ?? record.startedAt,
          );
          if (run) {
            runId = run.id;
            detail.externalRef = { provider: detail.provider, repo, runId: run.id, url: run.url };
          }
        }
        if (runId) {
          await instance.ci.cancelRun(repo, runId);
          detail.cancelRequestedAt = now;
          detail.error = undefined;
        } else {
          detail.error = "External run not yet visible — reconciling during sync";
        }
        detail.status = "CANCELLING";
      } catch (err) {
        // Provider did not accept the request: stay CANCELLING and let sync
        // re-attempt against the provider's confirmed state.
        detail.status = "CANCELLING";
        detail.error = `Cancellation pending provider confirmation: ${err instanceof Error ? err.message : "unknown error"}`;
      }
    }

    const status = aggregateStatus(details.map((d) => d.status));
    await this.db.pipelineExecutions.update(record.id, {
      status,
      stageStatuses: Object.fromEntries(details.map((d) => [d.stageId, d.status])),
      stageDetails: details,
      cancelRequestedAt: now,
      endedAt: TERMINAL_EXECUTION_STATUSES.includes(status) ? now : record.endedAt,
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

  /**
   * Bounded reconciliation (A3.3): re-queues the sync job for executions
   * whose polling cadence was lost (worker restarts, queue outages). Each
   * execution is re-queued at most MAX_RECOVERY_ATTEMPTS times.
   */
  async reconcileStale(
    opts: { olderThanMs?: number; limit?: number } = {},
  ): Promise<number> {
    if (!this.enqueue) return 0;
    const olderThan = new Date(Date.now() - (opts.olderThanMs ?? 120_000));
    const stale = await this.db.pipelineExecutions.listStaleNonTerminal(
      olderThan,
      opts.limit ?? 50,
    );
    let enqueued = 0;
    for (const rec of stale) {
      if ((rec.recoveryAttempts ?? 0) >= MAX_RECOVERY_ATTEMPTS) continue;
      const attempts = await this.db.pipelineExecutions.bumpRecovery(rec.id);
      if (attempts > MAX_RECOVERY_ATTEMPTS) continue;
      try {
        await this.enqueue({
          queue: "ci-events",
          data: { tenantId: rec.tenantId, executionId: rec.id, pollCount: 0 },
        });
        enqueued += 1;
      } catch (err) {
        getLogger().warn(
          { err: (err as Error).message, executionId: rec.id },
          "reconciliation re-enqueue failed (will retry next sweep)",
        );
      }
    }
    return enqueued;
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
  // Internals — orchestration
  // -------------------------------------------------------------------------

  private async start(
    tenantId: string,
    pipeline: PipelineRecord,
    input: ExecutionCreateInput,
    trigger: ExecutionTrigger,
    actor: ExecutionActor,
    sourceEventId?: string,
  ): Promise<ExecutionDTO> {
    // Immutable snapshot (A1.9): deferred dispatch always runs against the
    // published definition captured NOW, never the live pipeline record.
    const snapshot: PipelineDefinitionDTO = {
      stages: pipeline.definition.stages.map((s) => ({ ...s, config: { ...s.config } })),
      connections: pipeline.definition.connections.map((c) => ({ ...c })),
    };
    const details: StageExecutionDetail[] = snapshot.stages.map((s) => ({
      stageId: s.id,
      name: s.name,
      type: s.type,
      provider: s.provider,
      status: "PENDING" as ExecutionStatus,
      attempts: 0,
    }));

    const record = await this.db.pipelineExecutions.create({
      tenantId,
      pipelineId: pipeline.id,
      pipelineVersion: pipeline.version,
      status: "PENDING",
      trigger,
      commitSha: input.commitSha,
      branch: input.ref,
      environmentId: input.environmentId ?? pipeline.environmentId,
      projectId: pipeline.projectId,
      stageStatuses: Object.fromEntries(details.map((d) => [d.stageId, d.status])),
      stageDetails: details,
      definitionSnapshot: snapshot,
      sourceEventId,
      inputs: input.inputs ?? {},
      startedAt: new Date(),
    });

    const advanced = await this.advance(tenantId, record.id);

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
          stages: snapshot.stages.length,
        },
      },
    );

    if (!TERMINAL_EXECUTION_STATUSES.includes(advanced.status) && this.enqueue) {
      await this.enqueue({
        queue: "ci-events",
        data: { tenantId, executionId: record.id, pollCount: 0 },
      }).catch((err: unknown) => {
        getLogger().warn(
          { err: (err as Error).message, executionId: record.id },
          "ci-events enqueue failed (reconciliation sweep will recover it)",
        );
      });
    }
    return this.get(tenantId, record.id);
  }

  /**
   * Graph-driven dispatch (A1.1/A1.2/A1.4/A1.5): repeatedly re-loads the
   * execution and dispatches every PENDING stage whose prerequisites have
   * reached the required state, until no further progress is possible.
   * Progress is persisted after every pass so a worker restart resumes
   * exactly where the previous process left off.
   */
  private async advance(tenantId: string, executionId: string): Promise<PipelineExecutionRecord> {
    for (let guard = 0; guard < 100; guard++) {
      const record = requireFound(
        await this.db.pipelineExecutions.findByTenantAndId(tenantId, executionId),
        "Execution not found",
      );
      if (TERMINAL_EXECUTION_STATUSES.includes(record.status)) return record;

      const definition = definitionOf(record);
      const stagesById = new Map(definition.stages.map((s) => [s.id, s]));
      const byId = new Map(record.stageDetails.map((d) => [d.stageId, d]));
      const order = topoOrder(definition.stages, definition.connections);
      let progressed = false;

      for (const stage of order) {
        const detail = byId.get(stage.id);
        if (!detail || detail.status !== "PENDING") continue;

        if (detail.dispatchedAt) {
          // A claim exists but no result was recorded — the claiming process
          // crashed mid-flight (A1.7). CI stages must NEVER be re-dispatched:
          // mark them RUNNING so sync discovers the provider run instead.
          // Scan stages may hold an already-requested scan, so they are never
          // re-dispatched either: sync verifies the scan reference and marks
          // the stage UNKNOWN when the claim lost it (honest, never fabricated).
          if (CI_STAGE_TYPES.includes(detail.type) || SCAN_STAGE_TYPES.includes(detail.type)) {
            detail.status = "RUNNING";
            detail.error = undefined;
            detail.config = {
              ...detail.config,
              repo: str(stage.config.repo),
              workflowId: str(stage.config.workflowId),
              ref: record.branch ?? "main",
            };
          } else {
            // Local stages have no external side effects — safe to reclaim.
            detail.dispatchedAt = undefined;
          }
          progressed = true;
          continue;
        }

        const decision = stageDecision(stage, definition, record, byId);
        if (decision.state === "wait") continue;
        if (decision.state === "skip" || decision.state === "fail") {
          detail.status = decision.state === "skip" ? "SKIPPED" : "FAILED";
          detail.error = decision.reason;
          detail.endedAt = new Date();
          progressed = true;
          continue;
        }

        const now = new Date();
        const claimed = await this.db.pipelineExecutions.claimStageDispatch(
          executionId,
          stage.id,
          now,
        );
        if (!claimed) continue; // another process claimed it — re-check next pass

        const result = await this.dispatchStage(
          tenantId,
          stage,
          {
            ref: record.branch ?? "main",
            branch: record.branch,
            inputs: record.inputs ?? {},
            commitSha: record.commitSha,
            projectId: record.projectId,
            executionId: record.id,
          },
          { ...detail, dispatchedAt: now, startedAt: now, attempts: detail.attempts + 1 },
        );
        Object.assign(detail, result);
        progressed = true;
      }

      if (!progressed) return record;
      await this.persistProgress(record);
    }
    // Defensive: never loop forever — return the persisted state as-is.
    return requireFound(
      await this.db.pipelineExecutions.findByTenantAndId(tenantId, executionId),
      "Execution not found",
    );
  }

  /** Persists the current stage state + aggregate status (A1.6). */
  private async persistProgress(record: PipelineExecutionRecord): Promise<void> {
    const status = aggregateStatus(record.stageDetails.map((d) => d.status));
    const patch: Parameters<typeof this.db.pipelineExecutions.update>[1] = {
      status,
      stageStatuses: Object.fromEntries(
        record.stageDetails.map((d) => [d.stageId, d.status]),
      ),
      stageDetails: record.stageDetails,
    };
    const wasNonTerminal = !TERMINAL_EXECUTION_STATUSES.includes(record.status);
    if (TERMINAL_EXECUTION_STATUSES.includes(status)) {
      patch.endedAt = new Date();
      if (status === "FAILED" && !record.error) {
        patch.error = "One or more stages failed — see stage details";
      }
    }
    await this.db.pipelineExecutions.update(record.id, patch);
    if (wasNonTerminal && TERMINAL_EXECUTION_STATUSES.includes(status)) {
      await this.auditFinished(record.tenantId, record, status);
    }
  }

  private async auditFinished(
    tenantId: string,
    record: PipelineExecutionRecord,
    status: ExecutionStatus,
  ): Promise<void> {
    await this.audit.record(
      tenantId,
      { actorId: SYSTEM_ACTOR.id, actorEmail: SYSTEM_ACTOR.email },
      {
        action: "execution.finished",
        resourceType: "pipeline_execution",
        resourceId: record.id,
        outcome: "SUCCESS",
        metadata: { pipelineId: record.pipelineId, status, trigger: record.trigger },
      },
    );
  }

  /**
   * Refreshes a RUNNING CI stage from the provider. Honors configured stage
   * timeouts (A1.3) and auto-retry via onFailure=RETRY (A1.3): a provider-
   * confirmed FAILED stage is reset to PENDING (up to retryCount times) so
   * the advance pass re-dispatches it.
   */
  private async refreshRunningStage(
    tenantId: string,
    detail: StageExecutionDetail,
    stage: PipelineStageDTO,
    record: PipelineExecutionRecord,
    now: Date,
  ): Promise<void> {
    if (SCAN_STAGE_TYPES.includes(detail.type)) {
      await this.refreshScanStage(record, detail, stage, now);
      return;
    }
    if (!CI_STAGE_TYPES.includes(detail.type) || !detail.provider) return;
    const repo = str(detail.config?.repo);
    const workflowId = str(detail.config?.workflowId);
    if (!repo || !workflowId) return;

    const start = detail.startedAt ?? record.startedAt;
    if (stage.timeoutSeconds && start && now.getTime() - start.getTime() > stage.timeoutSeconds * 1000) {
      detail.status = "UNKNOWN";
      detail.error = `Stage exceeded its configured ${stage.timeoutSeconds}s timeout without a terminal provider status`;
      detail.endedAt = now;
      return;
    }

    try {
      const { instance } = await this.loadProvider(tenantId, detail.provider);
      if (!instance.ci) return;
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
          detail.dispatchedAt ?? record.startedAt,
        );
        if (!run) {
          detail.attempts += 1;
          return;
        }
      }
      detail.externalRef = { provider: detail.provider, repo, runId: run.id, url: run.url };
      if (run.commitSha && !record.commitSha) record.commitSha = run.commitSha;
      detail.status = run.status as ExecutionStatus;
      if (STAGE_TERMINAL.includes(detail.status)) {
        detail.endedAt = now;
        if (detail.status === "FAILED") {
          detail.error = `CI run concluded: ${run.conclusion ?? "failure"}`;
          if (stage.onFailure === "RETRY" && detail.attempts <= (stage.retryCount ?? 0)) {
            // Re-dispatch on the next advance pass — the claim is cleared so
            // the stage is dispatched again exactly like the first attempt.
            detail.status = "PENDING";
            detail.externalRef = undefined;
            detail.dispatchedAt = undefined;
            detail.cancelRequestedAt = undefined;
            detail.endedAt = undefined;
            detail.error = `Retrying stage after CI failure (attempt ${detail.attempts})`;
          }
        }
      }
    } catch (err) {
      // Failed external integration must never crash the app — keep the
      // last known status and let the next poll retry.
      getLogger().warn(
        { err: (err as Error).message, executionId: record.id, stageId: detail.stageId },
        "execution sync: stage refresh failed (will retry)",
      );
      detail.attempts += 1;
    }
  }

  /**
   * Refreshes a RUNNING scan stage from its real scan record (B5). The scan
   * is executed by the platform's isolated scan workers; the stage status is
   * derived ONLY from the scan's terminal state. A stage whose scan is still
   * in flight stays RUNNING; a lost scan reference, a vanished scan record
   * or a truncated output are reported honestly — never fabricated.
   */
  private async refreshScanStage(
    record: PipelineExecutionRecord,
    detail: StageExecutionDetail,
    stage: PipelineStageDTO,
    now: Date,
  ): Promise<void> {
    const scanId = detail.externalRef?.scanId;
    if (!scanId) {
      detail.status = "UNKNOWN";
      detail.error = "Scan stage claim lost its scan reference — result cannot be verified";
      detail.endedAt = now;
      return;
    }
    const start = detail.startedAt ?? record.startedAt;
    if (
      stage.timeoutSeconds &&
      start &&
      now.getTime() - start.getTime() > stage.timeoutSeconds * 1000
    ) {
      detail.status = "UNKNOWN";
      detail.error = `Stage exceeded its configured ${stage.timeoutSeconds}s timeout without a terminal scan status`;
      detail.endedAt = now;
      return;
    }
    const scan = await this.db.securityScans.findById(scanId);
    if (!scan) {
      detail.status = "UNKNOWN";
      detail.error = "Linked security scan no longer exists — result cannot be verified";
      detail.endedAt = now;
      return;
    }
    if (scan.commitSha && !record.commitSha) record.commitSha = scan.commitSha;
    this.applyScanResult(detail, scan.status, scan.errorMessage, now);
    if (detail.status === "FAILED" && stage.onFailure === "RETRY" && detail.attempts <= (stage.retryCount ?? 0)) {
      // Re-dispatch on the next advance pass — the claim is cleared so the
      // stage is dispatched again, requesting a fresh scan.
      detail.status = "PENDING";
      detail.externalRef = undefined;
      detail.dispatchedAt = undefined;
      detail.cancelRequestedAt = undefined;
      detail.endedAt = undefined;
      detail.error = `Retrying stage after scan failure (attempt ${detail.attempts})`;
    }
  }

  /**
   * Maps a scan record's status onto the stage. Provider truth wins: a
   * COMPLETED scan is SUCCEEDED, FAILED/TIMED_OUT are FAILED, CANCELLED is
   * CANCELLED, and INCOMPLETE (truncated output) is FAILED — insufficient
   * evidence must never pass a stage. Non-terminal scans leave the stage
   * untouched so the poll continues.
   */
  private applyScanResult(
    detail: StageExecutionDetail,
    scanStatus: ScanStatus,
    scanError: string | undefined,
    now: Date,
  ): void {
    switch (scanStatus) {
      case "PENDING":
      case "RUNNING":
        return; // still in flight — keep polling
      case "COMPLETED":
        detail.status = "SUCCEEDED";
        break;
      case "FAILED":
      case "TIMED_OUT":
        detail.status = "FAILED";
        detail.error = `Security scan concluded: ${scanStatus.toLowerCase()}${scanError ? ` — ${scanError}` : ""}`;
        break;
      case "INCOMPLETE":
        // Truncated output is insufficient evidence — never a pass.
        detail.status = "FAILED";
        detail.error = "Security scan output was truncated/incomplete — results cannot be trusted as complete";
        break;
      case "CANCELLED":
        detail.status = "CANCELLED";
        break;
    }
    detail.endedAt = now;
  }

  /**
   * Cancellation reconciliation (A3): a CANCELLING stage only becomes
   * CANCELLED when the provider reports the run cancelled. If the provider
   * reports a different terminal state, the provider's truth wins — we never
   * overwrite a confirmed result with a requested one. When no remote run is
   * observable within the discovery window the stage is cancelled locally
   * (there is nothing external to cancel); when the provider never confirms
   * within the confirmation window the stage becomes UNKNOWN, not CANCELLED.
   */
  private async reconcileCancellation(
    tenantId: string,
    detail: StageExecutionDetail,
    record: PipelineExecutionRecord,
    now: Date,
  ): Promise<void> {
    if (SCAN_STAGE_TYPES.includes(detail.type)) {
      // Scan cancellation reconciliation (B5): the stage resolves against
      // the scan's real terminal state. No scan-cancel backend exists, so
      // the scan keeps running; when it finishes, the scan's truth wins —
      // including a completed scan that finished despite the request.
      const scanId = detail.externalRef?.scanId;
      if (!scanId) {
        detail.status = "UNKNOWN";
        detail.error = "Cancelled scan stage lost its scan reference — result cannot be verified";
        detail.endedAt = now;
        return;
      }
      const scan = await this.db.securityScans.findById(scanId);
      if (!scan) {
        detail.status = "UNKNOWN";
        detail.error = "Linked security scan no longer exists — cancellation cannot be verified";
        detail.endedAt = now;
        return;
      }
      if (!TERMINAL_SCAN_STATUSES.includes(scan.status)) return; // still running — keep polling
      if (scan.status === "CANCELLED") {
        detail.status = "CANCELLED";
        detail.endedAt = now;
        return;
      }
      this.applyScanResult(detail, scan.status, scan.errorMessage, now);
      if (detail.status === "SUCCEEDED") {
        detail.error = "Security scan completed before the cancellation took effect";
      }
      return;
    }
    if (!CI_STAGE_TYPES.includes(detail.type) || !detail.provider) {
      detail.status = "CANCELLED";
      detail.endedAt = now;
      return;
    }
    if (!detail.externalRef?.runId) {
      if (
        record.cancelRequestedAt &&
        now.getTime() - record.cancelRequestedAt.getTime() > CANCEL_DISCOVERY_WINDOW_MS
      ) {
        detail.status = "CANCELLED";
        detail.error = "No external run was observed within the cancellation reconciliation window";
        detail.endedAt = now;
      }
      return;
    }
    if (
      detail.cancelRequestedAt &&
      now.getTime() - detail.cancelRequestedAt.getTime() > CANCEL_CONFIRM_WINDOW_MS
    ) {
      detail.status = "UNKNOWN";
      detail.error = "Cancellation was requested but the provider never confirmed within the reconciliation window";
      detail.endedAt = now;
      return;
    }
    const repo = str(detail.config?.repo);
    if (!repo) {
      detail.status = "CANCELLED";
      detail.error = "Stage has no provider repository configuration";
      detail.endedAt = now;
      return;
    }
    try {
      const { instance } = await this.loadProvider(tenantId, detail.provider);
      if (!instance.ci) {
        detail.status = "CANCELLED";
        detail.error = "Provider does not support CI operations";
        detail.endedAt = now;
        return;
      }
      const run = await instance.ci.getRun(repo, detail.externalRef.runId);
      const runId = detail.externalRef.runId;
      if (!runId) return;
      detail.externalRef = { ...detail.externalRef, url: run.url };
      if (!detail.cancelRequestedAt) {
        // First sight of the run since cancellation — make sure the provider
        // actually received a cancel request (rate-limit safe: only once).
        await instance.ci.cancelRun(repo, runId);
        detail.cancelRequestedAt = now;
      }
      if (run.status === "CANCELLED") {
        detail.status = "CANCELLED";
        detail.endedAt = now;
        return;
      }
      if (TERMINAL_EXECUTION_STATUSES.includes(run.status as ExecutionStatus)) {
        // Provider truth wins: the run finished despite the cancellation.
        detail.status = run.status as ExecutionStatus;
        detail.error = `CI run reached ${run.status} before the cancellation took effect`;
        detail.endedAt = now;
      }
      // Still running — stay CANCELLING and keep polling.
    } catch (err) {
      getLogger().warn(
        { err: (err as Error).message, executionId: record.id, stageId: detail.stageId },
        "execution sync: cancellation reconciliation failed (will retry)",
      );
      detail.attempts += 1;
    }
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
    ctx: {
      ref: string;
      branch?: string;
      inputs: Record<string, string>;
      commitSha?: string;
      projectId?: string;
      executionId: string;
    },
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
          return await this.dispatchCiStage(tenantId, stage, ctx.ref, ctx.inputs, base);
        case "SAST_SCAN":
        case "SCA_SCAN":
        case "SECRET_SCAN":
          return await this.dispatchScanStage(tenantId, stage, ctx, base);
        case "DEPLOYMENT":
          return await this.dispatchReleaseGate(tenantId, stage, ctx, base);
        case "NOTIFICATION":
          // Platform-internal stage: no external system is involved — the
          // platform records the stage as completed without claiming any
          // provider result.
          return { ...base, status: "SUCCEEDED", endedAt: new Date() };
        default:
          return {
            ...base,
            status: "UNKNOWN",
            error: `Stage type ${stage.type} has no execution backend`,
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

  /**
   * DEPLOYMENT stage = security release gate (B6). Deterministic, evaluated
   * server-side against persisted evidence: BLOCK or INSUFFICIENT_EVIDENCE
   * fails the stage (blocking downstream stages per the pipeline graph),
   * only PASS succeeds. The gate never performs or claims a deployment — a
   * clear gate is recorded with gateVerdict PASS, nothing more. No component
   * (including any AI analysis) may override a verdict.
   */
  private async dispatchReleaseGate(
    tenantId: string,
    stage: PipelineStageDTO,
    ctx: {
      ref: string;
      branch?: string;
      commitSha?: string;
      projectId?: string;
      executionId?: string;
    },
    base: StageExecutionDetail,
  ): Promise<StageExecutionDetail> {
    const repo = str(stage.config.repo);
    if (!repo) {
      return this.fail(base, `Stage "${stage.name}" requires config.repo to evaluate the release gate`);
    }
    const evaluation = await this.securityPolicies.evaluate(
      tenantId,
      {
        repository: repo,
        branch: ctx.branch,
        commitSha: ctx.commitSha,
        projectId: ctx.projectId,
      },
      SYSTEM_ACTOR,
    );
    if (evaluation.verdict === "PASS") {
      return {
        ...base,
        status: "SUCCEEDED",
        config: { repo, gateVerdict: "PASS" },
        endedAt: new Date(),
      };
    }
    const blockers = evaluation.checks
      .filter((c) => c.verdict !== "PASS")
      .map((c) => `${c.rule.type}: ${c.detail}`)
      .join("; ");
    const message =
      evaluation.verdict === "BLOCK"
        ? `Security release gate BLOCKED: ${blockers}`
        : `Security release gate has INSUFFICIENT_EVIDENCE: ${blockers}`;
    // B7: notify security operators about the gate failure. Dedup is per
    // execution + stage, so retries never duplicate the email.
    if (this.notifications) {
      await this.notifications.notify(tenantId, {
        type: "GATE_BLOCKED",
        key: `gate-blocked:${ctx.executionId ?? "unknown"}:${stage.id}`,
        subject: `[Pre-Mortem AI] Security release gate failed: ${repo}`,
        body:
          `The security release gate for repository ${repo}` +
          `${ctx.branch ? ` (${ctx.branch})` : ""} evaluated ` +
          `${evaluation.verdict}${blockers ? `: ${blockers}` : ""}.`,
        metadata: {
          repository: repo,
          verdict: evaluation.verdict,
          executionId: ctx.executionId ?? "",
        },
      });
    }
    return {
      ...base,
      status: "FAILED",
      error: message,
      config: { repo, gateVerdict: evaluation.verdict },
      endedAt: new Date(),
    };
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
      externalRef: { provider, repo },
      config: { repo },
      endedAt: new Date(),
    };
  }

  /**
   * Scan-stage dispatch (B5): requests a scan from the Security Command
   * Center — the platform's isolated scan workers execute the real scanner
   * (Semgrep/Trivy/Gitleaks) and the stage tracks the actual scan record.
   * Nothing is simulated: the stage resolves only when the scan reaches a
   * terminal state, and only that terminal state is reflected.
   */
  private async dispatchScanStage(
    tenantId: string,
    stage: PipelineStageDTO,
    ctx: { ref: string; branch?: string; commitSha?: string; executionId: string },
    base: StageExecutionDetail,
  ): Promise<StageExecutionDetail> {
    const repo = str(stage.config.repo);
    if (!repo) {
      return this.fail(base, `Stage "${stage.name}" requires config.repo to scan`);
    }
    // The switch in dispatchStage already guarantees a scan stage type here.
    const scanner = SCAN_STAGE_SCANNERS[stage.type as "SAST_SCAN" | "SCA_SCAN" | "SECRET_SCAN"];
    const scan = await this.securityScans.request(
      tenantId,
      {
        scanner,
        repository: repo,
        branch: ctx.branch,
        commitSha: ctx.commitSha,
        trigger: "PIPELINE_STAGE",
        triggerRef: `execution:${ctx.executionId}:stage:${stage.id}`,
      },
      SYSTEM_ACTOR,
    );
    return {
      ...base,
      status: "RUNNING",
      externalRef: { scanId: scan.id },
      config: { repo, ref: ctx.ref },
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
          base.dispatchedAt ?? base.startedAt,
        );
        if (discovered) {
          return {
            ...withAttempt,
            status: discovered.status as ExecutionStatus,
            externalRef: { provider, repo, runId: discovered.id, url: discovered.url },
            config: { repo, workflowId, ref },
            endedAt: STAGE_TERMINAL.includes(discovered.status as ExecutionStatus)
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

// ---------------------------------------------------------------------------
// Orchestration helpers
// ---------------------------------------------------------------------------

type StageDecision =
  | { state: "ready" }
  | { state: "wait" }
  | { state: "skip"; reason: string }
  | { state: "fail"; reason: string };

/**
 * Decides whether a PENDING stage may run (A1.1–A1.4):
 *  - conditions are evaluated deterministically against the execution context
 *    (invalid conditions fail the stage; unmet conditions skip it);
 *  - every prerequisite must be in a terminal state;
 *  - FAILED prerequisites block the stage unless the prerequisite opted out
 *    with onFailure=CONTINUE;
 *  - CANCELLED/UNKNOWN prerequisites block the stage (their outcome can
 *    never be verified as "ready").
 */
function stageDecision(
  stage: PipelineStageDTO,
  definition: PipelineDefinitionDTO,
  record: PipelineExecutionRecord,
  byId: Map<string, StageExecutionDetail>,
): StageDecision {
  if (stage.condition) {
    const result = evaluateConditionString(stage.condition, {
      ref: record.branch,
      branch: record.branch,
      trigger: record.trigger,
      commitSha: record.commitSha,
      inputs: record.inputs ?? {},
    });
    if ("error" in result) {
      return { state: "fail", reason: result.error };
    }
    if (!result.passed) {
      return { state: "skip", reason: `Condition not met: ${stage.condition}` };
    }
  }
  const stagesById = new Map(definition.stages.map((s) => [s.id, s]));
  for (const conn of definition.connections) {
    if (conn.to !== stage.id) continue;
    const prereqStage = stagesById.get(conn.from);
    const prereq = byId.get(conn.from);
    if (!prereqStage || !prereq) continue;
    switch (prereq.status) {
      case "SUCCEEDED":
      case "SKIPPED":
        continue;
      case "FAILED":
        if (prereqStage.onFailure === "CONTINUE") continue;
        return {
          state: "skip",
          reason: `Prerequisite stage "${prereq.name}" failed`,
        };
      case "CANCELLED":
        return {
          state: "skip",
          reason: `Prerequisite stage "${prereq.name}" was cancelled`,
        };
      case "UNKNOWN":
        return {
          state: "skip",
          reason: `Prerequisite stage "${prereq.name}" has an unverifiable state`,
        };
      default:
        return { state: "wait" }; // PENDING / RUNNING / CANCELLING
    }
  }
  return { state: "ready" };
}

/** Kahn's algorithm over the published connections (cycles cannot exist post-publish). */
function topoOrder(
  stages: PipelineStageDTO[],
  connections: PipelineDefinitionDTO["connections"],
): PipelineStageDTO[] {
  const byId = new Map(stages.map((s) => [s.id, s]));
  const indegree = new Map(stages.map((s) => [s.id, 0]));
  const adj = new Map(stages.map((s) => [s.id, [] as string[]]));
  for (const c of connections) {
    if (!byId.has(c.from) || !byId.has(c.to) || c.from === c.to) continue;
    if (!adj.get(c.from)!.includes(c.to)) {
      adj.get(c.from)!.push(c.to);
      indegree.set(c.to, (indegree.get(c.to) ?? 0) + 1);
    }
  }
  const queue = stages.filter((s) => (indegree.get(s.id) ?? 0) === 0).map((s) => s.id);
  const order: PipelineStageDTO[] = [];
  while (queue.length > 0) {
    const id = queue.shift()!;
    order.push(byId.get(id)!);
    for (const next of adj.get(id) ?? []) {
      const d = (indegree.get(next) ?? 1) - 1;
      indegree.set(next, d);
      if (d === 0) queue.push(next);
    }
  }
  // Defensive: publish validation rejects cycles, but never drop stages.
  for (const s of stages) {
    if (!order.includes(s)) order.push(s);
  }
  return order;
}

/** The immutable definition the execution must keep using (A1.9). */
function definitionOf(record: PipelineExecutionRecord): PipelineDefinitionDTO {
  if (record.definitionSnapshot && record.definitionSnapshot.stages.length > 0) {
    return record.definitionSnapshot;
  }
  // Legacy records created before snapshots existed: derive a dependency-free
  // definition from the persisted stage details (matches Phase 2 behavior).
  return {
    stages: record.stageDetails.map((d) => ({
      id: d.stageId,
      name: d.name,
      type: d.type,
      provider: d.provider,
      config: (d.config ?? {}) as PipelineStageDTO["config"],
    })),
    connections: [],
  };
}

/**
 * Aggregates stage statuses into the execution status. FAILED dominates,
 * then UNKNOWN (unverifiable), then CANCELLING (requested but unconfirmed);
 * SUCCEEDED requires every stage to be SUCCEEDED/SKIPPED; anything else
 * stays RUNNING. SKIPPED is never a failure.
 */
export function aggregateStatus(statuses: ExecutionStatus[]): ExecutionStatus {
  if (statuses.length === 0) return "UNKNOWN";
  if (statuses.some((s) => s === "FAILED")) return "FAILED";
  if (statuses.some((s) => s === "UNKNOWN")) return "UNKNOWN";
  if (statuses.some((s) => s === "CANCELLING")) return "CANCELLING";
  if (statuses.every((s) => s === "SUCCEEDED" || s === "SKIPPED" || s === "CANCELLED")) {
    return statuses.some((s) => s === "CANCELLED") ? "CANCELLED" : "SUCCEEDED";
  }
  return "RUNNING";
}

/** Mongo duplicate-key detection (E11000) — unique-index races are benign. */
function isDuplicateKeyError(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    (err as { code?: number }).code === 11000
  );
}

function str(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

export { NON_TERMINAL as NON_TERMINAL_EXECUTION_STATUSES };
