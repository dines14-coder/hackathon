# Phase 1 Acceptance Report — Foundation and Security

Date: 2026-12-04 · Status: **ACCEPTED (by evidence)** · Author: development agent (Qoder), with user-approved environment bootstrap

## 1. Scope

Per MASTER_SPECIFICATION.md §30 (Phase 1), this phase delivered the secure foundation of Pre-Mortem AI: monorepo, authentication/authorization, tenant isolation, core domain CRUD, audit trail, data-classification policy, encrypted secret-store interfaces, enterprise web shell, background-worker scaffold, and the automated foundation test suite.

## 2. Delivered

| Area | Deliverable | Evidence |
| --- | --- | --- |
| Repository | npm-workspace monorepo: `apps/api`, `apps/web`, `apps/worker`, `packages/shared` | typecheck clean in all 4 |
| Auth | Registration gate (first user → SUPER_ADMIN), login, JWT access (15 min) + rotated httpOnly refresh cookie `pmrt`, reuse detection revokes the family, logout, CSRF double-submit, lockout after 5 failures/15 min, password reset + change, invitation accept, uniform error responses (no account enumeration), rate limits (login 10/15 min, auth 100/15 min, api 300/15 min) | 20 auth-service tests + route tests + live checks #1–5, #14 |
| Authorization | 9 roles → 29-permission matrix from `@premortem/shared`; server-side enforcement via `requirePermission`/`projectAccess`; environment role gates | RBAC tests + routes test (VIEWER invite & denial) |
| Tenant isolation | Every service queries through `findByTenantAndId`; cross-tenant ids resolve to 404 | routes test + live check #11 |
| Domain | Projects CRUD (code uniqueness, archive semantics, delete-after-archive) and Environments CRUD (PRODUCTION always production, default `requireRole: DEVOPS_ENGINEER`, production delete restricted to org admins) | routes test + live checks #6–#10 |
| Audit | Async audit sink; filterable `/audit`; failed authorizations also audited | routes test + live check #13 |
| Data classification | 4-level policy (PUBLIC/INTERNAL/CONFIDENTIAL/RESTRICTED) with defaultProviderMode/allowedProviderModes/allowRawTransfer; per-tenant CRUD | classification service tests + routes test |
| Secrets | AES-256-GCM encrypted secret store behind a pluggable interface | secret-store tests |
| Web | Vite + React 18 + Tailwind v4 shell: login/forgot/reset/accept-invite flows, protected + permission-gated routes, dark/light themes, dashboard, projects (list/detail), environments, users (invite/roles), audit, settings; Phase 2+ navigation rendered as honest "unavailable" states | 9 component/unit tests |
| Worker | BullMQ registry (12 queues), health server, graceful shutdown; **0 processors registered (honest Phase 1 state)** | 6 worker tests + live check #15 |
| Ops | Docker Compose (mongo, redis, api, worker, web) with health checks; Dockerfiles; `.env.example` files; `scripts/verify-live.ps1` | live acceptance pass |

## 3. Verification evidence

- **Automated**: 96/96 tests passing (`npm test`), typecheck clean (`npm run typecheck`). Details in [TEST_RESULTS.md](TEST_RESULTS.md).
- **Live stack**: MongoDB 7 + Redis 7 via Docker Compose, API on :4000, worker on :4002, web on :5173 — **15/15 live checks passed** via `scripts/verify-live.ps1` (registration gate, cookie rotation + CSRF, CRUD, dashboard aggregation, audit, lockout counting, worker health).
- **Defects found & fixed during verification** (also listed in TEST_RESULTS.md): shared-package ESM loading, undefined-field wipe on PATCH (both PATCH services hardened with `omitUndefined`), zod enum literal-type loss, missing `level` on ClassificationRule.

## 4. Honest limitations (not hidden, per spec §31.12)

1. **No AI provider calls** — the AI Security Gateway is Phase 4; the classification policy is enforced-ready but dormant.
2. **Password-reset emails are logged to the notification outbox, not sent** — SMTP/Teams/Slack connectors are Phase 2.
3. **Rate limiting is in-memory** (single instance) — ADR-012; Redis store planned for multi-instance.
4. **Secret-store master key comes from env only** — KMS rotation is a Phase 8 item.
5. **Worker queues have no consumers yet** — consumers arrive with their phases.
6. **Integration tests against live Mongo/Redis** are separated as `test:integration` and were not part of this acceptance run; the live acceptance script covers the equivalent happy path on the real stack.

## 5. Not part of Phase 1 (backlogged per plan)

Integration marketplace, visual pipeline studio, security command center, Pre-Mortem AI risk engine, deployment governance, observability, incident management, copilot, reports — Phases 2–8 in IMPLEMENTATION_PLAN.md.

## 6. Decision

**Phase 1 is accepted.** Foundation requirements (§8 auth, §5–6 repo/UI, §10 core domain, §26–29 data/API/worker models) are implemented, automated-tested, and live-verified. Phase 2 (connector SDK + GitHub connectors + pipeline studio) can begin.

## 7. How to run it

```powershell
cd premortem-ai
npm install
docker compose up -d mongo redis        # Docker Desktop required
npm run dev:api                          # API on :4000  (Swagger at /api-docs)
npm run dev:worker                       # worker on :4002
npm run dev:web                          # web on :5173
powershell -File scripts/verify-live.ps1 # 15 live acceptance checks
```

First user to register at `http://localhost:5173` becomes the SUPER_ADMIN of tenant "Hemas".
