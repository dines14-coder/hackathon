# Pipeline Architecture — Studio, Lifecycle & Execution

How pipelines are modeled, validated, versioned, triggered and executed in Phase 2. Rule zero: **execution happens on external CI providers; the application never runs user code.**

## Data model

### Pipeline (`pipeline_records` / `PipelineModel`)

| Field | Meaning |
| --- | --- |
| `tenantId` | owning tenant — every query is tenant-scoped |
| `name`, `description` | display + docs |
| `status` | `DRAFT` → `PUBLISHED` → `ARCHIVED` |
| `version` | 0 until first publish; +1 on every publish |
| `definition` | `PipelineDefinitionDTO` — stages + connections (the editable working copy) |
| `triggers` | `{type: MANUAL, SCM_WEBHOOK, SCHEDULE, ...}` — manual always implied |

### Immutable version snapshot (`pipeline_versions` / `PipelineVersionModel`)

Every publish stores a `PipelineVersionModel` snapshot `{pipelineId, version, definition, publishedAt}`. Executions record `pipelineVersion`, so history is reproducible even after later edits. Editing a PUBLISHED pipeline flips it back to DRAFT — the published version remains intact until the next successful publish.

### Stage definition (`PipelineStageDTO`)

`id`, `name`, `type` (one of 13), `provider` (connector id — e.g. `github-ci`), `config` (free-form; SCM/CI stages carry `{repo, workflowId}`), `inputs`, `dependsOn`/connections, `condition`, `timeoutSeconds`, `retryCount`, `onFailure` (CONTINUE/FAIL), `environmentId`, `secretRefs`, `notificationConfig`.

### Execution (`pipeline_executions` / `PipelineExecutionModel`)

| Field | Meaning |
| --- | --- |
| `status` | uniform `ExecutionStatus`: PENDING/RUNNING/SUCCEEDED/FAILED/CANCELLED/UNKNOWN |
| `trigger` | MANUAL / PIPELINE_WEBHOOK / SCM_WEBHOOK / SCHEDULE / API |
| `commitSha`, `branch`, `environmentId` | trigger context |
| `externalRef` | the PRIMARY external CI run (provider, repo, runId, url) |
| `stageStatuses` | per-stage-id status map |
| `stageDetails` | ordered `StageExecutionDetail[]`: name, type, provider, status, externalRef, dispatch config snapshot (`{repo, workflowId, ref}`), attempts, error, startedAt/endedAt |
| `error` | aggregate-level failure explanation |

`WebhookEventRecord` additionally persists `{eventType, deliveryId, integrationId, payload, status, metadata: {repo, branch, commitSha}}` for idempotent webhook processing.

## Validation & publish gate

`validatePipelineDefinition(definition, availableProviders)` (in `@premortem/shared`) runs at create-time (structural) and publish-time (structural + provider). Issue codes:

- **Structural**: `duplicate_stage_id`, `invalid_connection`, `self_connection`, `duplicate_connection`, `multiple_entry_stages`, `circular_dependency`, `unreachable_stage` (only checked when exactly one entry stage exists), `empty_pipeline`.
- **Backend availability**: `stage_unavailable` — stage types whose execution backend does not exist yet in this phase.
- **Provider**: `provider_missing` (required category, none selected), `provider_wrong_category` (provider's connector category ≠ stage's required category), `provider_not_enabled` (integration exists but disabled in this tenant).

Publish is atomic: validate → create immutable version snapshot → bump `version` + set `PUBLISHED`. A pipeline with any issue cannot be published — the UI surfaces the same issues via `/pipelines/validate` before the user tries.

Stage type → required connector category:

| Stage types | Required category |
| --- | --- |
| SCM_CHECKOUT | SCM |
| BUILD, UNIT_TEST, INTEGRATION_TEST, CUSTOM_CHECK, PRE_MORTEM_ASSESSMENT, POST_DEPLOYMENT_VERIFICATION | CI |
| SAST_SCAN, SCA_SCAN, SECRET_SCAN | SECURITY_SCANNING |
| DEPLOYMENT_APPROVAL, DEPLOYMENT | CD |
| NOTIFICATION | NOTIFICATIONS (optional) |

## Execution flow

### Trigger

1. `POST /pipelines/:pipelineId/executions` (permission `pipeline:write`) → `ExecutionService.trigger`; non-PUBLISHED → 409.
2. A `PENDING` execution record is created with the trigger context.
3. Stages are evaluated in definition order respecting connection edges; each stage runs through `dispatchStage`:
   - **SCM_CHECKOUT** → load the stage's SCM provider instance (resolved by connector id against the tenant's enabled integrations), verify the repository/branch exists via `listBranches` → SUCCEEDED with `externalRef {provider, repo}`; missing config or unreachable repo → FAILED with a real error.
   - **CI stage types** → load the CI provider instance, require `config.repo` + `config.workflowId`, `triggerWorkflow(repo, workflowId, ref, inputs)` with up to `retryCount + 1` attempts on retryable errors → RUNNING. GitHub returns 204 without a run id, so `discoverRun` polls `listRuns` (matching workflow id, branch, started-after-dispatch) to attach the real run id/url.
   - **NOTIFICATION** → platform-internal status event → SUCCEEDED (no provider needed).
   - **Anything without a backend** (unavailable stage types can't be published, so this is defensive) → UNKNOWN, never fabricated.
4. The aggregate status is computed (`FAILED` dominates → `UNKNOWN` → `CANCELLED`; all `SUCCEEDED` → SUCCEEDED; else RUNNING) and, while live, a `ci-events` job is enqueued with `{tenantId, executionId, pollCount: 0}`.

### Sync (bounded polling)

- `POST /executions/:executionId/sync` (manual) or the `ci-events` worker (automatic).
- Each sync re-reads every CI stage from the provider (`getRun`, or `listRuns` re-discovery), updates `stageDetails`/`stageStatuses`, recomputes the aggregate, and audits `execution.status_changed`.
- The worker re-enqueues with `delayMs: 30_000` and `pollCount + 1` while RUNNING; at `MAX_SYNC_POLLS` (120 ≈ 1 hour) the execution is marked **UNKNOWN with an explanatory error** — the sync window is a documented limit, and no status is invented beyond it.
- Terminal executions are idempotent no-ops on sync.

### Cancel

- `POST /executions/:executionId/cancel` (permission `pipeline:write`), 409 on terminal executions.
- Forwards `cancelRun` to every RUNNING stage's provider; stages that confirm → CANCELLED; provider-side failure → UNKNOWN with the real error; already-terminal stages untouched.

### Webhook-driven execution

- `POST /api/v1/integrations/webhook` receives raw bodies (`express.raw`), verifies HMAC-SHA256, dedupes by `(integrationId, deliveryId)`, persists the event, and fire-and-forgets a `scm-processing` job.
- The worker marks the event VERIFIED → `triggerFromWebhook` matches tenant pipelines whose triggers include `SCM_WEBHOOK` and whose SCM stage config filters (`repo`, `branch`, `integrationId`) match the payload metadata → creates executions with trigger `SCM_WEBHOOK` → marks the event PROCESSED. Already-processed events short-circuit (idempotency). Unmatched events stay PROCESSED (no execution — that is honest, not an error).

## Status honesty

| Provider state | Execution status |
| --- | --- |
| GitHub queued / in_progress / pending / requested / waiting | RUNNING |
| completed + success | SUCCEEDED |
| completed + failure / timed_out / startup_failure | FAILED |
| completed + cancelled / skipped | CANCELLED |
| unknown/unknown, sync-window exhaustion | UNKNOWN |

`UNKNOWN` means exactly what it says. There is no code path that converts an unknown provider state into SUCCEEDED or FAILED.

## Worker topology

```
                       ┌───────────────────────────────────────┐
 GitHub webhook ──────▶│ API :4000  /integrations/webhook      │
                       │  raw body → HMAC → dedup → enqueue    │
                       └───────────────┬───────────────────────┘
                                       │ BullMQ "scm-processing"
                       ┌───────────────▼───────────────────────┐
                       │ worker :4002                          │
                       │  scm-processing: VERIFIED →           │
                       │    triggerFromWebhook → PROCESSED     │
                       │  ci-events: sync → RUNNING? re-enqueue│
                       │    (30s delay, pollCount < 120)       │
                       └───────────────┬───────────────────────┘
                                       │ BullMQ "ci-events"
                        API trigger/sync also enqueue here ────┘
```

Both processes share the domain services via `@premortem/api/worker-support` (`buildWorkerSupport`): same Mongo repositories, same encrypted secret store, same `ExecutionService` — so worker-side status transitions are identical to API-side ones.

Workers: `{concurrency: 4, attempts: 3, backoff: exponential 5s}`. Retryable `ConnectorError`s rethrow (BullMQ retry); terminal failures mark the job FAILED and are swallowed — a broken external integration degrades that one job, never the worker.

## API surface

| Method + path | Permission | Purpose |
| --- | --- | --- |
| `POST /pipelines` | pipeline:write | create draft (template definition) |
| `GET /pipelines` | pipeline:read | list (status filter, pagination) |
| `GET /pipelines/:id` | pipeline:read | detail incl. definition |
| `PATCH /pipelines/:id` | pipeline:write | rename/description/definition (PUBLISHED → DRAFT) |
| `POST /pipelines/:id/publish` | pipeline:write | validate + snapshot + version bump |
| `POST /pipelines/:id/duplicate` | pipeline:write | clone as draft |
| `POST /pipelines/:id/archive` | pipeline:write | archive (blocks edits) |
| `DELETE /pipelines/:id` | pipeline:write | delete + versions |
| `GET /pipelines/:id/versions` | pipeline:read | version history |
| `POST /pipelines/validate` | pipeline:read | preview validation for the builder |
| `POST /pipelines/:id/executions` | pipeline:write | trigger a run (published only) |
| `GET /pipelines/:id/executions` | pipeline:read | run history (status filter, pagination) |
| `GET /executions` | pipeline:read | all tenant executions |
| `GET /executions/:id` | pipeline:read | execution + stage details |
| `POST /executions/:id/sync` | pipeline:write | force provider sync |
| `POST /executions/:id/cancel` | pipeline:write | forward cancel to providers |

## UI routes

- `/pipelines` — list + templates + duplicate/archive/delete + status filter
- `/pipelines/:pipelineId` — React Flow builder (palette, inspector, validate/save/publish, version history)
- `/pipelines/:pipelineId/runs` — run history + trigger form (ref/commit SHA) + status filter
- `/executions/:executionId` — stage timeline with provider deep links, sync/cancel, auto-refresh while live

All routes sit behind the authenticated app shell and use the shared permission model; read-only users see Runs and Open actions, write-only users additionally see trigger/sync/cancel/publish.
