# Implementation Plan

Eight-phase delivery per the master specification (§30). Work is strictly phase-by-phase; earlier functionality is preserved and never regressed. Each phase ends with a phase acceptance report and updated `DEVELOPMENT_STATUS.md` + `TEST_RESULTS.md`.

## Phase 1 — Foundation and Security ✅ COMPLETE (accepted 2026-12-04)

Phase 1.1 security hardening ✅ COMPLETE — see `docs/PHASE_1_1_SECURITY_REVIEW.md`.

Deliverable: a runnable, tested enterprise shell with secure authentication, tenant isolation, project and environment management, and the security architecture foundations.

| Item | Status |
| --- | --- |
| Monorepo (npm workspaces) + tsconfig base | ✅ |
| API: Express + TS + Pino + Swagger | ✅ |
| MongoDB (Mongoose) + Redis (ioredis/BullMQ) connectivity | ✅ |
| Authentication: login, refresh rotation, logout, password reset/change, invitations, lockout, rate limiting, CSRF defense | ✅ |
| RBAC (role→permission matrix) + tenant isolation server-side | ✅ |
| Project CRUD + environment management | ✅ |
| Enterprise UI shell (sidebar, top nav, themes, breadcrumbs, notifications) | ✅ |
| Basic dashboard fed by real persisted data | ✅ |
| AI data classification policy schema + defaults | ✅ |
| Encrypted secret storage interface (AES-256-GCM) | ✅ |
| Audit logging foundation | ✅ |
| Worker process + BullMQ queue definitions | ✅ |
| Docker Compose + Dockerfiles + nginx | ✅ |
| Foundation tests (auth, RBAC, isolation, CRUD, components) | ✅ |

## Phase 2 — Connectors and Pipelines ✅ COMPLETE (accepted 2026-12-04)

Connector SDK, Integration Hub, GitHub SCM + GitHub Actions connectors, secure webhooks, pipeline CRUD, visual pipeline builder (React Flow), execution status sync, connector contract tests. Report: `docs/PHASE_2_IMPLEMENTATION_REPORT.md`.

### Phase 2 stabilization pass (Task A) ✅ COMPLETE

Graph-aware orchestration (deps, parallel, retries, timeouts, idempotent dispatch), webhook reliability (durable idempotency, enqueue recovery, monitoring), cancellation (CANCELLING state + reconciliation sweep), and a security verification pass (secrets scan, gitignore, regression checks). Report: `docs/PHASE_2_STABILIZATION_REPORT.md`.

| Item | Status |
| --- | --- |
| Connector SDK workspace (`packages/connectors`) + integration data models | ✅ |
| Integration Marketplace UI + APIs (credentials encrypted, never returned raw) | ✅ |
| GitHub SCM connector (repos/branches/commits/PRs/files, HMAC webhook verification) | ✅ |
| GitHub Actions CI connector (workflows/dispatch/status/history/jobs/cancel) | ✅ |
| Webhook ingestion (signature verify, delivery dedup, persisted metadata) | ✅ |
| Pipeline CRUD + publish gate + immutable version snapshots + duplicate/archive | ✅ |
| Visual pipeline builder (React Flow, 13 stage types, templates, validation preview) | ✅ |
| Execution service (trigger/sync/cancel/list, per-stage dispatch, run discovery, honest statuses) | ✅ |
| Execution dashboard (run history, stage timeline, provider deep links) | ✅ |
| Background workers (scm-processing + ci-events processors, shared services) | ✅ |
| **Task A**: graph-aware orchestration (deps, parallel, retries, timeouts, idempotent dispatch) | ✅ |
| **Task A**: webhook reliability (durable idempotency, enqueue recovery, monitoring) | ✅ |
| **Task A**: cancellation (CANCELLING state + reconciliation sweep) | ✅ |
| **Task A**: security verification (secrets scan, gitignore, regressions) | ✅ |
| Tests: unit/integration/security/UI (227 passing) + typecheck + build | ✅ |
| Docs: PHASE_2_IMPLEMENTATION_REPORT, PHASE_2_STABILIZATION_REPORT, CONNECTOR_SDK, PIPELINE_ARCHITECTURE, INTEGRATION_SECURITY | ✅ |

## Phase 3 — Security Command Center ✅ COMPLETE (accepted 2026-12-04)

Semgrep/Trivy/Gitleaks scanner SDK + adapters, automated scan orchestration, SARIF/JSON ingestion with dedup and lifecycle, Security Command Center frontend, activated pipeline scan stages, security policies + deterministic release gates, outbox-backed security notifications, DefectDojo documented deferral, operational controls (limits, redaction, retention, audit). Reports: `docs/PHASE_3_IMPLEMENTATION_REPORT.md`, `docs/SECURITY_SCANNER_ARCHITECTURE.md`, `docs/SECURITY_POLICY_GUIDE.md`, `docs/DEFECTDOJO_DEFERRAL.md`. Full test pass + acceptance recording in `docs/TEST_RESULTS.md`.

| Item | Status |
| --- | --- |
| **B1** Scanner SDK workspace (`packages/scanners`): Semgrep/Trivy/Gitleaks adapters + hardened runner | ✅ |
| **B2** Automated scan orchestration (scan CRUD, trigger/poll/cancel/recovery) + worker `security-scans` processor | ✅ |
| **B3** Findings ingestion (JSON/SARIF), dedup, lifecycle (statuses + accepted-risk expiry), audit | ✅ |
| **B4** Security Command Center frontend (overview / scans / findings / policies) | ✅ |
| **B5** Pipeline SAST/SCA/SECRET_SCAN stages activated (dispatch, poll, cancel, recovery + web editor) | ✅ |
| **B6** Security policies + release gates (server-side, deterministic) + DEPLOYMENT stage gate dispatch + web editor | ✅ |
| **B7** Security notifications (outbox pattern, attempt caps, honest FAILED, delivery sweeps, worker processor, routes) | ✅ |
| **B8** DefectDojo adapter — **documented deferral** (optional item; see `DEFECTDOJO_DEFERRAL.md`) | ✅ |
| **B9** Operational controls: scan limits, output caps, SSRF guards, concurrency 1, retention sweeps (90 d findings / 30 d notifications), audit | ✅ |
| **C** Full test pass + acceptance recording: typecheck (6 workspaces), 419 unit tests, 14 live-MongoDB integration tests, item-by-item recording incl. honest NOT-EXECUTED for the E2E scan (binaries absent) | ✅ |
| **D** Documentation: status, plan, traceability, ADRs, TEST_RESULTS + phase reports + guides | ✅ |

## Phase 4 — Core AI Intelligence (backlog)

Complete AI Security Gateway (provider routing, authorization-aware retrieval, secret redaction), deterministic risk scoring engine, evidence correlation, assessment history, incident similarity, AI recommendations, risk dashboards, risk evaluation tests.

## Phase 5 — Testing and Deployments (backlog)

Test ingestion + suite management, deployment readiness, approval workflows, policy enforcement, deployment orchestration + status, post-deployment verification, rollback integration, e2e release tests.

## Phase 6 — Observability and Incidents (backlog)

Monitoring integration, logs/traces ingestion, service health, dependency mapping, incident management, root-cause correlation, email failure monitoring, business workflow tracing, alerting, operational dashboards.

## Phase 7 — AI Copilot and Analytics (backlog)

AI chat with secure read-only tools, evidence-linked answers, conversation history, cross-tool correlation, AI runbooks, reports + analytics, SLO and delivery metrics, copilot security tests.

## Phase 8 — Production Hardening (backlog)

Security assessment, prompt-injection testing, tenant-isolation verification, load/recovery testing, backup validation, production configuration, CI/CD for the platform itself, deployment documentation, final acceptance testing.

## Non-functional commitments (all phases)

- Real persistence only; no fabricated data or mock integrations presented as real.
- All inputs validated at API boundaries (Zod); all authorization server-side.
- Unit + integration tests per feature; actual results recorded in `TEST_RESULTS.md`.
- Docs updated each phase: status, decisions, traceability, test results.
