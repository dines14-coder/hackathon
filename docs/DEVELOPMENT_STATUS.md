# Development Status

Current phase: **Phase 2 — Connectors and Pipelines** (COMPLETE — accepted 2026-12-04). Phase 1 (Foundation & Security) and Phase 1.1 (Security Hardening) are COMPLETE and remain green.

## Verification status

- `npm run typecheck` — clean across all **5** workspaces (`api`, `web`, `worker`, `shared`, `connectors`)
- `npm test` — **227/227 passing** (API 172, worker 18, web 12, shared 15, connectors 10)
- Live acceptance pass — API + worker + web against MongoDB + Redis: health, login, pipeline create, draft-trigger rejection (409), honest publish rejection (`provider_missing`), execution list endpoints, tenant-scoped 404s, worker health (`processors: 2`, `phase: 2`). See `TEST_RESULTS.md` and `PHASE_2_IMPLEMENTATION_REPORT.md`.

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

### Web (`apps/web`)
- React 18 + TypeScript + Vite + Tailwind CSS (navy/slate/indigo, light/dark themes)
- React Router with protected + permission-gated routes; app shell with labeled unavailable states for later phases
- Pages: Login, Forgot/Reset password, Accept invite, Dashboard, Projects (list/detail), Environments, Users (invite/roles), Audit log, Settings, **Integrations** (Phase 2), **Pipelines** (Phase 2), **Pipeline builder** (React Flow), **Pipeline runs**, **Execution detail** (Phase 2)

### Worker (`apps/worker`)
- BullMQ queue registry (12 queues) — **`scm-processing`** and **`ci-events`** processors live (Phase 2)
- Shared domain services via `@premortem/api/worker-support` (same repos/secret store/execution service as the API)
- Health endpoint reporting Redis/queues/processors/phase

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

## Next steps

1. Start Phase 3 (Security Command Center: Semgrep/Trivy/Gitleaks, scan orchestration, findings console) per IMPLEMENTATION_PLAN.md.
2. Optionally add CI (GitHub Actions) to keep `npm test` + `typecheck` green on every commit.
