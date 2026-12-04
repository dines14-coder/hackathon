# Development Status

Current phase on this branch: **Phase 6 — Monitoring, Logs, Incidents and Dependency Health** (COMPLETE on `feature/phase6`, not merged). Phases 1–2 (Foundation/Security, Connectors/Pipelines) are COMPLETE and remain green; Phases 3–5 are owned by a parallel developer on separate branches — their status lives with that branch.

## Verification status

- `npm run typecheck` — clean for `api`, `web`, `worker`, `shared`; `connectors` has one pre-existing test-file error (`http.test.ts:68` TS2339, untouched by Phase 6)
- `npm test` — **294/294 passing** (API 227, worker 26, web 16, shared 15, connectors 10) as of 2026-12-04
- Web production build (`vite build`) succeeds.
- Phase 6 API coverage: 47 service tests + 8 end-to-end route tests + 8 worker tests + 4 frontend tests. See `PHASE_6_REPORT.md` for the full endpoint/permission table and test breakdown.

## What exists today

### Monorepo
- npm workspaces: `apps/api`, `apps/web`, `apps/worker`, `packages/shared`, `packages/connectors`
- Shared TypeScript base config; per-workspace tsconfigs; root scripts (`dev:*`, `test`, `typecheck`)
- Docker Compose stack (mongo, redis, api, worker, web) with health checks and Dockerfiles
- `.env.example`, `README.md`, PowerShell dev/verify scripts

### API (`apps/api`)
- Express + TypeScript, Pino logging, helmet, CORS, cookie-parser
- Zod validation at every route boundary; centralized error handler; Swagger at `/api-docs`
- Socket.IO namespace `/platform` (authenticated; health broadcasts)
- **Authentication**: login, refresh-token rotation with reuse detection, logout, password reset (outbox), password change, invitation accept, account lockout, rate limiting, CSRF header on cookie endpoints
- **Authorization**: role→permission matrix from `@premortem/shared`; server-side enforcement; tenant scoping in every service; project membership grants project-scoped permissions
- **Projects & environments**: full CRUD with per-tenant scoping, code uniqueness, archive semantics
- **Audit logging**: async audit sink; filterable `/audit` endpoint
- **Data classification**: per-tenant policy CRUD with documented defaults
- **Secrets**: AES-256-GCM encrypted secret store behind a pluggable interface
- **Bootstrap**: creates default tenant + admin from env on first startup (production-gated per Phase 1.1)
- **Integration Marketplace** (Phase 2): catalog, CRUD, masked credentials, test-connection
- **Pipelines** (Phase 2): CRUD, publish validation + immutable version snapshots, duplicate/archive/delete, version history
- **Executions** (Phase 2): trigger/sync/cancel/list with per-stage dispatch to external CI providers, run discovery, honest statuses, bounded sync
- **Webhooks** (Phase 2): HMAC-verified GitHub events with delivery-id dedup, persisted metadata, worker hand-off
- **Monitoring** (Phase 6): ingestion (healthcheck/availability/responseTimeMs/errorRate/errorCount/cpuPercent/memoryPercent/requestsPerMinute), derived service health snapshots, history, read-only workflow observability, honest deployment-status unavailable
- **Logs** (Phase 6): batch ingestion with request/correlation IDs, severity/service/free-text search, by-request correlation, retention TTLs, server-side sensitive-data redaction
- **Incidents** (Phase 6): manual + alert-driven creation, OPEN→ACKNOWLEDGED→INVESTIGATING→RESOLVED→CLOSED state machine, owner assignment, timeline, comments, tenant-validated evidence, HYPOTHESIS vs CONFIRMED root causes, audit logging
- **Dependencies** (Phase 6): HTTP/DATABASE/JOB/INTEGRATION kinds, SSRF-guarded checks (HTTPS + hostname allowlist + loopback opt-in), consecutive-failure tracking, check history with TTL
- **Alerts & notifications** (Phase 6): rule CRUD with scopes/thresholds/windows, dedup + suppression, acknowledge, auto-incident creation, per-channel delivery records with retry/backoff and delivery history

### Web (`apps/web`)
- React 18 + TypeScript + Vite + Tailwind CSS (navy/slate/indigo, light/dark themes)
- React Router with protected + permission-gated routes; app shell with labeled unavailable states for later phases
- Pages: Login, Forgot/Reset password, Accept invite, Dashboard, Projects (list/detail), Environments, Users (invite/roles), Audit log, Settings, **Integrations** (Phase 2), **Pipelines** (Phase 2), **Pipeline builder** (React Flow), **Pipeline runs**, **Execution detail** (Phase 2), **Monitoring** (Phase 6), **Logs** (Phase 6), **Incidents + Incident detail** (Phase 6), **Alerts** (Phase 6), **Dependencies** (Phase 6)

### Worker (`apps/worker`)
- BullMQ queue registry (12 queues) — **5 processors live**: `scm-processing`, `ci-events` (Phase 2) + `monitoring-correlation`, `dependency-checks`, `notification-delivery` (Phase 6)
- Alert-rule and dependency sweeps per tenant (`OBSERVABILITY_SWEEP_INTERVAL_SECONDS`)
- Shared domain services via `@premortem/api/worker-support` (same repos/secret store/execution service as the API)
- Health endpoint reporting Redis/queues/processors/phase (`phase: 6`, `processors: 5`)

### Connector SDK (`packages/connectors`)
- Provider definitions, capability interfaces, SSRF-guarded HTTP, error taxonomy
- GitHub SCM connector (repos/branches/commits/PRs/files, HMAC webhook verification)
- GitHub Actions CI connector (workflows/dispatch/runs/jobs/cancel, honest status mapping)

## Known limitations (Phase 2)

1. **No AI provider calls yet** — the AI Security Gateway is Phase 4.
2. **Password-reset emails are logged, not sent** — SMTP/Teams/Slack connectors arrive with Phase 6.
3. **Single-instance rate limiting** — in-memory store (ADR-012); Redis store planned for multi-instance.
4. **Secret-store key management** — master key from env only; KMS rotation is a Phase 8 item.
5. **Five pipeline stage types** (SAST/SCA/SECRET_SCAN/PRE_MORTEM_ASSESSMENT/DEPLOYMENT_APPROVAL) are palette-visible but publish-blocked until their Phase 3/4 execution backends exist — by design (no fabricated execution).
6. **Notification stages** fall back to platform status events until notification providers land (Phase 6).
7. **Connectors are GitHub-only** — the marketplace catalog is extensible; other providers arrive per phase.

## Known limitations (Phase 6)

1. **Notification transports** — WEBHOOK delivery target only (`NOTIFICATION_WEBHOOK_URL`); EMAIL/SLACK/TEAMS deliveries record honest retry/FAILED states until real transports are connected.
2. **No automatic collectors yet** — monitoring/log ingestion is API-driven (PUSH); connector-based collection (e.g. scraping CI logs) is not wired.
3. **Resource-usage metrics** supported by schema/UI but no connected data source provides them yet.
4. **DATABASE/JOB dependency checks without an authorized collector** report UNKNOWN by design.
5. **Phase 5 deployment events** — reported as unavailable, never fabricated.
6. **Swagger (`openapi.json`) stale since Phase 1** — pre-existing; Phase 6 endpoints are documented in `PHASE_6_REPORT.md` and shared zod schemas.
7. **Connectors typecheck** — one pre-existing test-file error (`http.test.ts:68`), untouched by Phase 6.
8. **Workflows tab is execution-level** — per-stage detail lives on the Execution detail page.

## Next steps

1. Merge coordination: `feature/phase6` is unmerged; Phase 3/4/5 land on parallel branches — run the full suite after merging.
2. Wire real notification transports and authorized collectors.
3. Regenerate OpenAPI coverage for Phases 2–6.
4. Proceed to Phase 7 (Copilot) consuming the read-only observability evidence endpoints.
