# Phase 2 Implementation Report — Connectors, Pipelines & Execution

**Status: COMPLETE — accepted 2026-12-04**
**Scope**: master specification §11 (Universal Integration Marketplace), §12 (Visual Pipeline Studio), §27 API extensions, §28 background workers, §31 development rules, §32 phase acceptance report.

This report covers the full Phase 2 delivery, including the Phase 1.1 security-hardening gate that ran immediately before Phase 2 (separate report: [PHASE_1_1_SECURITY_REVIEW.md](./PHASE_1_1_SECURITY_REVIEW.md)).

## 1. What was delivered

| Step | Deliverable | Where | Status |
| --- | --- | --- | --- |
| 4 | Connector SDK + integration data models | `packages/connectors/`, `packages/shared/src/schemas/integration.ts` | ✅ |
| 5 | Integration Marketplace UI + APIs (credentials encrypted, never returned raw) | `apps/api/src/routes/integrations.ts`, `apps/api/src/services/integrationService.ts`, `apps/web/src/pages/Integrations.tsx` | ✅ |
| 6 | GitHub SCM connector (repos/branches/commits/PRs/files, HMAC webhook verification, delivery-id dedup) | `packages/connectors/src/github/scm.ts`, `apps/api/src/routes/webhooks.ts` | ✅ |
| 7 | GitHub Actions CI connector (workflows/dispatch/status/history/jobs/cancel, honest status mapping) | `packages/connectors/src/github/ci.ts` | ✅ |
| Task 4 | Visual Pipeline Studio (React Flow): CRUD, duplication, versioning, draft/published, history, triggers, templates, 13 stage types, publish validation | `apps/api/src/services/pipelineService.ts`, `apps/api/src/routes/pipelines.ts`, `apps/web/src/pages/Pipelines.tsx`, `apps/web/src/pages/PipelineDetail.tsx` | ✅ |
| Task 4 | Execution tracking & history: trigger/sync/cancel/list, per-stage dispatch, external refs, persisted metadata | `apps/api/src/services/executionService.ts`, `apps/api/src/routes/executions.ts` | ✅ |
| Task 4 | Execution dashboard with authorized deep links | `apps/web/src/pages/PipelineRuns.tsx`, `apps/web/src/pages/ExecutionDetail.tsx` | ✅ |
| Task 5 | Background workers (Redis/BullMQ): SCM webhook ingestion, CI execution sync | `apps/worker/src/processors.ts`, `apps/api/src/workerSupport.ts` | ✅ |
| Task 6 | Security rules (SSRF guard, encrypted secrets, HMAC verification, tenant scoping, permission gates) | see [INTEGRATION_SECURITY.md](./INTEGRATION_SECURITY.md) | ✅ |
| Task 7 | Tests: unit/integration/security/UI | 227 tests, see [TEST_RESULTS.md](./TEST_RESULTS.md) | ✅ |
| Task 8 | UI quality: every visible action works or is explicitly labeled unavailable | 5 stage types labeled “later phase”; publish blocks them with real issue codes | ✅ |
| Task 9 | Documentation | this report + [CONNECTOR_SDK.md](./CONNECTOR_SDK.md), [PIPELINE_ARCHITECTURE.md](./PIPELINE_ARCHITECTURE.md), [INTEGRATION_SECURITY.md](./INTEGRATION_SECURITY.md); status/decision/traceability/test docs updated | ✅ |

## 2. Acceptance criteria — evidence

### 2.1 Integration marketplace (§11)

- `POST/GET/PATCH /api/v1/integrations`, `POST /:id/test-connection`, `DELETE /:id` — permission `integration:write`; list/read under `integration:read`. Tenant-scoped; cross-tenant access returns 404.
- Credentials are AES-256-GCM encrypted at rest (`EncryptedSecretStore`); reads return masked placeholders only — verified by tests: `apps/api/src/tests/security/secretStore.test.ts` (6), `apps/api/src/tests/routes/integrations.routes.test.ts` (15).
- Catalog endpoint `/integrations/catalog` lists connector definitions from the registry (never instance secrets).
- GitHub SCM + GitHub Actions connectors available in the marketplace UI with category/description metadata.

### 2.2 Visual pipeline studio (§12, Task 4)

- Pipeline lifecycle: create → DRAFT v0; publish → version+1, immutable `PipelineVersionModel` snapshot; editing a PUBLISHED pipeline flips it to DRAFT; archive blocks edits; duplicate clones via `structuredClone` as a new draft; delete cascades versions.
- Definition validation (`validatePipelineDefinition` in `packages/shared/src/validation/pipeline.ts`) produces typed issue codes: `duplicate_stage_id`, `invalid_connection`, `self_connection`, `duplicate_connection`, `multiple_entry_stages`, `circular_dependency`, `unreachable_stage`, `stage_unavailable`, `provider_missing`, `provider_wrong_category`, `provider_not_enabled`, `empty_pipeline`.
- All 13 stage types from the spec are in the palette; the 5 with no execution backend in Phase 2 (SAST, SCA, SECRET_SCAN, PRE_MORTEM_ASSESSMENT, DEPLOYMENT_APPROVAL) render with a “later phase” label and **cannot be published** (`stage_unavailable`).
- Stage configuration supports: name, provider (filtered by the stage type's required connector category), repo + workflow id for SCM/CI stages, timeout, retries, on-failure policy, condition, and dependency edges.
- Publish gating: `provider_missing` / `provider_wrong_category` / `provider_not_enabled` issues are returned against the tenant's actual enabled integrations — verified live (publish of a pipeline with no enabled integrations returns 400 with `provider_missing`, see §4).

### 2.3 Execution — external CI only, nothing fabricated

- **No unrestricted shell runner exists anywhere in the application** — stages only dispatch to connected external CI/SCM providers.
- `ExecutionService` (`apps/api/src/services/executionService.ts`, 653 lines):
  - `trigger` — PUBLISHED pipelines only (409 otherwise); records trigger (MANUAL / PIPELINE_WEBHOOK / SCM_WEBHOOK / SCHEDULE / API), commit SHA, branch, environment, inputs.
  - Stage dispatch is sequential per definition order and dependency edges; each stage records `StageExecutionDetail` (status, external ref, attempts, error, start/end times, dispatch config snapshot `{repo, workflowId, ref}`).
  - `SCM_CHECKOUT` verifies the repository/branch exists on the provider before marking SUCCEEDED; `BUILD`/`UNIT_TEST`/`INTEGRATION_TEST`/`CUSTOM_CHECK`/`POST_DEPLOYMENT_VERIFICATION` dispatch real CI workflows; `NOTIFICATION` falls back to platform status events; stages without a backend return `UNKNOWN` honestly.
  - GitHub Actions `triggerWorkflow` returns a 204 without a run id → the service discovers the run by polling `listRuns` and matching workflow id + start time. No invented run ids.
  - `sync` re-reads provider status (mapped through `mapCiStatus`); bounded to 120 polls — on exhaustion the execution is marked `UNKNOWN` with an explanatory error, never a fabricated result.
  - `cancel` forwards to provider `cancelRun` per running stage; a provider-side cancellation failure yields `UNKNOWN`, not a lie.
  - Aggregate status: any FAILED stage → FAILED; else UNKNOWN → UNKNOWN; else CANCELLED → CANCELLED; all SUCCEEDED → SUCCEEDED; else RUNNING.
- Routes: `POST /pipelines/:pipelineId/executions` (pipeline:write), `GET /pipelines/:pipelineId/executions`, `GET /executions`, `GET /executions/:executionId` (pipeline:read), `POST /executions/:executionId/sync`, `POST /executions/:executionId/cancel` (pipeline:write). Tenant-scoped, 404 for missing/foreign records.
- Execution dashboard: run history per pipeline (status filter, pagination, trigger form with ref/commit SHA) at `/pipelines/:pipelineId/runs`; stage timeline with provider deep links (external URLs with `target="_blank" rel="noreferrer"`), sync/cancel actions disabled on terminal statuses, auto-refresh while running at `/executions/:executionId`.

### 2.4 Background workers (§28, Task 5)

- `apps/api/src/workerSupport.ts` exposes the shared domain services (Mongo repos, encrypted secret store, audit, integrations, executions) to the worker so both processes see identical persisted state.
- `apps/worker/src/processors.ts` registers BullMQ workers with `{connection, concurrency: 4, attempts: 3, backoff: exponential 5s}`:
  - `scm-processing` — webhook ingestion: load event, short-circuit if already PROCESSED (idempotency), mark VERIFIED, auto-trigger matching pipelines via `triggerFromWebhook`, mark PROCESSED. Retryable `ConnectorError`s rethrow (queue retry); terminal failures mark FAILED and are swallowed — **a failed external integration never crashes the worker**.
  - `ci-events` — execution sync with bounded re-polling: `pollCount` carried in job data; while the provider reports RUNNING and `pollCount < MAX_SYNC_POLLS (120)` the job re-enqueues itself with a 30s delay.
- Job data carries `tenantId` + `executionId`/`webhookEventId`; every processor logs tenant-scoped, correlation-ready context.
- Worker health (`:4002/health`) reports `phase: 2`, `processors: 2`, 12 queues, Redis connected.
- Webhook ingestion path: `express.raw` body before JSON parsing → HMAC-SHA256 signature verification → delivery-id dedup per (integration, delivery) → fire-and-forget enqueue to `scm-processing`. Persisted `WebhookEventRecord` metadata includes `{repo, branch, commitSha}` extracted from the payload.

### 2.5 Connector SDK (§ Task 4 step 4)

Extracted into its own workspace `packages/connectors` (`@premortem/connectors`) so both the API and worker share the same provider code without importing Express modules. Runtime is dependency-injected (`ConnectorRuntime` carries tenantId, integration id, config, secrets, guarded HTTP, audit) and has **no database access**. See [CONNECTOR_SDK.md](./CONNECTOR_SDK.md).

### 2.6 Security rules (Task 6)

Every rule applied to integration/pipeline/execution code paths: SSRF guard on all outbound connector HTTP (HTTPS-only, hostname allowlist, redirects refused, bounded timeouts), secrets encrypted at rest and never returned by APIs, HMAC verification with constant-time comparison, delivery dedup, tenant scoping in every service/repo call, permission gates on every route, honest error taxonomy (`ConnectorError` codes mapped to HTTP without leaking upstream bodies). Full detail: [INTEGRATION_SECURITY.md](./INTEGRATION_SECURITY.md).

### 2.7 Tests (Task 7) and UI quality (Task 8)

- 227 automated tests across 25 files, all passing; typecheck clean in all 5 workspaces; web production build clean. Details: [TEST_RESULTS.md](./TEST_RESULTS.md).
- UI: marketplace, pipeline list/builder, run history and execution detail all render persisted data only; every unavailable stage type is labeled “later phase”; draft/archived pipelines show explicit “publish before triggering” messaging; terminal executions disable sync/cancel.

## 3. Preserved Phase 1 functionality

No Phase 1 feature was removed or rebuilt: auth (login, refresh rotation, lockout, invitations, password reset), RBAC + tenant isolation, projects/environments, dashboard, audit, classification policy, secret store, the app shell and all existing pages remain intact and covered by the still-passing Phase 1 test suites (the Phase 1.1 security suite is part of the 172-test API run).

## 4. Verification evidence (2026-12-04)

**Automated**: API 172/172 · worker 18/18 · web 12/12 · shared 15/15 · connectors 10/10 → **227/227 passed, 0 failed**; `tsc --noEmit` clean in all 5 workspaces; `vite build` succeeds (132 modules).

**Live smoke against the running stack** (API :4000, worker :4002, web :5173; MongoDB + Redis connected):

1. API health — `{status:"ok", mongo:"connected", redis:"connected"}` ✅
2. Worker health — `{status:"ok", redis:"connected", queues:12, processors:2, phase:2}` ✅
3. Admin login → access + CSRF tokens ✅
4. Create draft pipeline (201) ✅
5. Trigger run on a draft → **409 CONFLICT** (only published pipelines execute) ✅
6. Publish without enabled integrations → **400 with `provider_missing` issue** (honest rejection; nothing fabricates providers) ✅
7. `GET /pipelines/:id/executions` → empty persisted history ✅
8. `GET /executions` → tenant-scoped list ✅
9. `GET /executions/exec-does-not-exist` → **404 NOT_FOUND** (no existence leak) ✅
10. Cleanup: delete smoke pipeline (204) ✅

Web SPA serves `/pipelines`, `/pipelines/:id`, `/pipelines/:id/runs`, `/executions/:id` (200 on the Vite dev server).

**During live verification one defect was found and fixed**: the worker's shared ioredis client used `maxRetriesPerRequest: 1`, which BullMQ rejects for blocking commands → changed to `maxRetriesPerRequest: null` in `apps/worker/src/index.ts`; worker now boots and processes queues correctly (regression-covered by the worker test suite passing post-change).

## 5. Known limitations (Phase 2)

1. **No AI provider calls** — Phase 4 (unchanged).
2. **Notification provider backends** — NOTIFICATION stages fall back to platform status events; email/Slack connectors arrive with Phase 6.
3. **Deployment stages** — DEPLOYMENT dispatches on the CI connector only (external-CI rule); native CD connectors are Phase 5.
4. **Five stage types** (SAST/SCA/SECRET_SCAN/PRE_MORTEM_ASSESSMENT/DEPLOYMENT_APPROVAL) are palette-visible but publish-blocked until their Phase 3/4 execution backends exist — by design (no fabricated execution).
5. **Rate limiting** remains in-memory (ADR-012) until multi-instance (Phase 8).
6. Live smoke used the dev bootstrap admin; a real GitHub organization was not available, so provider dispatch is proven by the stubbed-provider route tests (stateful GitHub Actions HTTP stub, 10 execution tests) rather than a live GitHub run.
