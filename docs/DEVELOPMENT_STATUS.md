# Development Status

Current status on this branch: **Phase 3 — Security Command Center** (incl. the stabilization pass of Part A's 10 gaps and the native DefectDojo-like Security Workspace of Part B) **and Phase 6 — Monitoring, Logs, Incidents, Alerts and Dependency Health** are COMPLETE and merged together. Phases 1 (Foundation & Security), 1.1 (Security Hardening) and 2 (Connectors and Pipelines, incl. the Task A stabilization pass) are COMPLETE and remain green. Phases 4–5 are owned by a parallel developer on separate branches — their status lives with that branch.

## Verification status

- `npm run typecheck` — clean across all **6** workspaces (`api`, `web`, `worker`, `shared`, `connectors`, `scanners`)
- `npm test` — full unit suite across all 6 workspaces (API, worker, web, shared, connectors, scanners); see `TEST_RESULTS.md` for the latest run
- `npm run test:integration` (API) — passing against live MongoDB (security repos: findings dedup/lifecycle, notification outbox, retention, tenant iteration; incl. cross-tenant upsert isolation)
- `packages/scanners` **live integration suite** (gap 9) — tests executing the real Semgrep/Trivy/Gitleaks binaries through the production `runScan` path, run inside the worker Docker image (see `TEST_RESULTS.md`)
- Task C acceptance recorded item-by-item in `TEST_RESULTS.md` — every item actually executed; item 12 (end-to-end scanner run) is EXECUTED in the worker Docker image (previously NOT EXECUTED — scanner binaries absent from the bare environment)
- Live acceptance pass (Phase 2) — API + worker + web against MongoDB + Redis: health, login, pipeline create, draft-trigger rejection (409), honest publish rejection (`provider_missing`), execution list endpoints, tenant-scoped 404s, worker health. See `TEST_RESULTS.md` and `PHASE_2_IMPLEMENTATION_REPORT.md`.
- **Phase 3 stabilization (Part A)** — the 10 pending gaps are fixed and regression-covered: git-credential checkout via a 0600 config file (no secrets in argv), worker Docker image ships the pinned scanner toolchain, durable scan-completion vs findings-ingestion ordering, fail-closed release gates (no applicable policies → INSUFFICIENT_EVIDENCE), findings linked to exact repository + commit, scanner queue retry/recovery/timeouts, tenant/project authorization on every security route (incl. a fixed cross-tenant `upsertMany` data-corruption bug), secret redaction/audit/credential management, live scanner integration tests, and retryable-vs-terminal email delivery. See `PHASE_3_IMPLEMENTATION_REPORT.md`.
- Phase 6 API coverage: service tests + end-to-end route tests + worker tests + frontend tests. See `PHASE_6_REPORT.md` for the full endpoint/permission table and test breakdown.

## What exists today

### Repository layout (split deploy)
- `backend/` — npm workspaces: `apps/api`, `apps/worker`, `packages/shared`, `packages/connectors`, `packages/scanners`
- `frontend/` — npm workspaces: `apps/web`, `packages/shared` (local copy for the SPA)
- Shared TypeScript base config per half; per-workspace tsconfigs; root scripts delegate to both halves (`dev:*`, `test`, `test:integration`, `typecheck`)
- Docker Compose stacks: backend (mongo, redis, api, worker) and frontend (web/nginx) with health checks and Dockerfiles — deployable independently
- `.env.example` per half, `README.md`, PowerShell dev/verify scripts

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
- **Pipelines** (Phase 2): CRUD, publish validation + immutable version snapshots, duplicate/archive/delete, version history; **scan + deployment-gate stages activated** (Phase 3)
- **Executions** (Phase 2/3): trigger/sync/cancel/list with per-stage dispatch, run discovery, honest statuses, bounded sync; **Phase 3**: SAST/SCA/SECRET_SCAN stages dispatch scans, DEPLOYMENT stages run the release gate, graph-aware orchestration (deps, parallel, retries, timeouts, idempotent dispatch), CANCELLING state + reconciliation sweep
- **Webhooks** (Phase 2): HMAC-verified GitHub events with delivery-id dedup, persisted metadata, worker hand-off; durable enqueue recovery + monitoring (Phase 3 stabilization)
- **Security Command Center** (Phase 3):
  - `/api/v1/security/scans` — scan CRUD, trigger, poll, cancel, recovery
  - `/api/v1/security/findings` — normalized findings, dedup, status lifecycle, accepted-risk expiry, tenant/project isolation
  - `/api/v1/security/policies` + release-gate evaluation — server-side, deterministic, fail-closed
  - `/api/v1/security/notifications` — outbox-backed security email alerts
  - Operational controls: scan limits, evidence redaction/caps, retention sweeps (worker), full audit trail
  - **Native DefectDojo-like Security Workspace** (Part B): `/api/v1/security/workspace/*` — products/applications, engagements, tests/scan records, report generation, findings linked to repositories/commits, remediation tracking, false-positive management, risk acceptance with approval + expiry, finding history (reopen/resolve), RBAC + tenant scoping — no DefectDojo dependency
- **Monitoring** (Phase 6): ingestion (healthcheck/availability/responseTimeMs/errorRate/errorCount/cpuPercent/memoryPercent/requestsPerMinute), derived service health snapshots, history, read-only workflow observability, honest deployment-status unavailable
- **Logs** (Phase 6): batch ingestion with request/correlation IDs, severity/service/free-text search, by-request correlation, retention TTLs, server-side sensitive-data redaction
- **Incidents** (Phase 6): manual + alert-driven creation, OPEN→ACKNOWLEDGED→INVESTIGATING→RESOLVED→CLOSED state machine, owner assignment, timeline, comments, tenant-validated evidence, HYPOTHESIS vs CONFIRMED root causes, audit logging
- **Dependencies** (Phase 6): HTTP/DATABASE/JOB/INTEGRATION kinds, SSRF-guarded checks (HTTPS + hostname allowlist + loopback opt-in), consecutive-failure tracking, check history with TTL
- **Alerts & notifications** (Phase 6): rule CRUD with scopes/thresholds/windows, dedup + suppression, acknowledge, auto-incident creation, per-channel delivery records with retry/backoff and delivery history

### Web (`apps/web`)
- React 18 + TypeScript + Vite + Tailwind CSS (navy/slate/indigo, light/dark themes)
- React Router with protected + permission-gated routes; app shell with labeled unavailable states for later phases
- Pages: Login, Forgot/Reset password, Accept invite, Dashboard, Projects (list/detail), Environments, Users (invite/roles), Audit log, Settings, **Integrations** (Phase 2), **Pipelines** (Phase 2), **Pipeline builder** (React Flow, incl. scan-stage + deployment-gate editors), **Pipeline runs**, **Execution detail** (Phase 2), **Security Command Center** (Phase 3): overview, scans, findings, policies, **Monitoring** (Phase 6), **Logs** (Phase 6), **Incidents + Incident detail** (Phase 6), **Alerts** (Phase 6), **Dependencies** (Phase 6)

### Worker (`apps/worker`)
- BullMQ queue registry (12 queues) — **7 processors live**: `scm-processing`, `ci-events` (Phase 2) + `security-scans`, `scan-ingestion`, `notification-delivery` (Phase 3) + `monitoring-correlation`, `dependency-checks`, `notification-delivery` (Phase 6, shared queue with payload-key dispatch)
- Alert-rule and dependency sweeps per tenant (`OBSERVABILITY_SWEEP_INTERVAL_SECONDS`)
- **Retention sweeps** (Phase 3): daily, per-ACTIVE-tenant purge of stale findings (90 d) and terminal notifications (30 d), fully audited
- **Notification sweeps** (Phase 3): overdue remediation + accepted-risk expiry (hourly) and lost-delivery recovery (every 5 minutes)
- **Recovery sweep** (Phase 3): re-enqueues lost webhook events and re-syncs stale executions (bounded), every minute
- Shared domain services via `@premortem/api/worker-support` (same repos/secret store/execution service as the API)
- Health endpoint reporting Redis/queues/processors/phase (`phase: 6`, `processors: 7`)

### Connector SDK (`packages/connectors`)
- Provider definitions, capability interfaces, SSRF-guarded HTTP, error taxonomy
- GitHub SCM connector (repos/branches/commits/PRs/files, HMAC webhook verification)
- GitHub Actions CI connector (workflows/dispatch/runs/jobs/cancel, honest status mapping)

### Scanner SDK (`packages/scanners`)
- **Semgrep (SAST)**, **Trivy (SCA)**, **Gitleaks (secrets)** adapters: CLI detection, argument construction, exit-code mapping, output parsing (JSON/SARIF)
- Hardened subprocess runner: `shell: false`, output caps, kill escalation, env whitelist, no network from the scanner process
- Findings normalization + evidence redaction before anything is persisted

## Known limitations

1. **No AI provider calls yet** — the AI Security Gateway is Phase 4.
2. **Security emails need a provider** — the outbox is production-shaped (PENDING → SENT only after a real provider accepts; FAILED otherwise), but no SMTP/provider adapter is configured in this environment; entries honestly stay PENDING/FAILED until one is wired (B7).
3. **Notification transports (Phase 6)** — WEBHOOK delivery target only (`NOTIFICATION_WEBHOOK_URL`); EMAIL/SLACK/TEAMS deliveries record honest retry/FAILED states until real transports are connected.
4. **No automatic collectors yet** — monitoring/log ingestion is API-driven (PUSH); connector-based collection (e.g. scraping CI logs) is not wired.
5. **Resource-usage metrics** supported by schema/UI but no connected data source provides them yet.
6. **DATABASE/JOB dependency checks without an authorized collector** report UNKNOWN by design.
7. **Phase 5 deployment events** — reported as unavailable, never fabricated.
8. **Live scanner runs happen inside the worker Docker image** — the pinned toolchain (git, semgrep 1.188.0, trivy 0.70.0, gitleaks 8.21.2) ships in `Dockerfile.worker` and the gap-9 live suite was executed there; the bare development environment still has no binaries on PATH, so live scans on the host are not run.
9. **DefectDojo export is a documented deferral** — the native workspace replaces the dependency; export remains optional. See `docs/DEFECTDOJO_DEFERRAL.md` (B8).
10. **Single-instance rate limiting** — in-memory store (ADR-012); Redis store planned for multi-instance.
11. **Secret-store key management** — master key from env only; KMS rotation is a Phase 8 item.
12. **PRE_MORTEM_ASSESSMENT pipeline stages** remain publish-blocked until the Phase 4 risk engine exists — by design (no fabricated execution).
13. **Connectors are GitHub-only** — the marketplace catalog is extensible; other providers arrive per phase.
14. **Mongoose unique indexes build asynchronously at startup** — idempotency guarantees (A1/A2/B3/B7) are backed by unique indexes; awaiting `Model.init()` at startup is the recorded hardening recommendation (ADR-021).
15. **Swagger (`openapi.json`) stale since Phase 1** — pre-existing; later-phase endpoints are documented in the phase reports and shared zod schemas.
16. **Workflows tab is execution-level** — per-stage detail lives on the Execution detail page.

## Next steps

1. Start Phase 4 (Core AI Intelligence: AI Security Gateway, deterministic risk scoring, evidence correlation) per IMPLEMENTATION_PLAN.md.
2. Wire a real email provider (SMTP or API) into `EmailProvider` to make security notifications live end-to-end, and real Phase 6 notification transports.
3. Optionally add CI (GitHub Actions) to keep `npm test` + `npm run test:integration` + `typecheck` green on every commit.
4. Optionally rebuild the worker image on a schedule so the scanner toolchain stays patched (pin bumps are one-line ARG changes in `Dockerfile.worker`).
5. Regenerate OpenAPI coverage for Phases 2–6.
6. Proceed to Phase 7 (Copilot) consuming the read-only observability evidence endpoints.
