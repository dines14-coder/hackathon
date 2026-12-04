# Test Results

Status: **executed and passing** — Node v26.14.0, npm 11.21.3, 2026-12-04 (Phase 2 complete, Phase 3 Security Command Center complete incl. the Part A stabilization pass and the native Security Workspace, Phase 1.1 hardened).

## Summary (most recent full pass — 2026-12-04, Phase 3 stabilization + workspace acceptance)

| Workspace | Files | Tests | Result |
| --- | --- | --- | --- |
| `packages/shared` | 1 | 22 | 22 passed |
| `packages/connectors` | 2 | 20 | 20 passed |
| `packages/scanners` | 3 | 23 | 23 passed |
| `apps/api` | 26 | 327 | 327 passed |
| `apps/web` | 5 | 16 | 16 passed |
| `apps/worker` | 9 | 59 | 59 passed |
| **Total (unit suites)** | **46** | **467** | **467 passed, 0 failed** |
| `apps/api` (integration — live MongoDB) | 1 | 14 | 14 passed |
| `packages/scanners` (live scanner suite — real binaries in the worker Docker image) | 1 | 4 | 4 passed |
| **Grand total executed** | **48** | **485** | **485 passed, 0 failed** |

`npm run typecheck` is clean across all six workspaces; the web production build (`vite build`) also passes.

## Task C acceptance recording (Phase 3)

Every item below was **actually executed**; results are recorded, not estimated.
Where external services are unavailable, controlled test doubles are used and the
unverified live scenarios are listed explicitly at the end of this section.

| # | Acceptance item | Executed? | Evidence / result |
| --- | --- | --- | --- |
| 1 | TS typechecking, all workspaces | Yes | Clean across `shared`, `connectors`, `scanners`, `api`, `worker`, `web` (`npm run typecheck`, 2026-12-04) |
| 2 | All existing automated tests | Yes | 467 unit tests / 46 files, 0 failed (see execution log) |
| 3 | Scanner connector contract tests | Yes | `scanners` (23): hardened `runCli` (no shell, output caps, SIGTERM→SIGKILL), SARIF/Gitleaks/Trivy parsers, argv contracts incl. `--error`/`--no-git`; `connectors` (20): guarded HTTP client, SSRF allowlist, error taxonomy |
| 4 | SARIF/JSON ingestion tests | Yes | `scanners` parser suites incl. malformed-input negatives; `api` `securityFindingService` ingest (JSON/SARIF rows → normalized findings, 10k cap, evidence redaction/cap) |
| 5 | Duplicate findings + status transitions | Yes | `securityFindingService` dedup/updateStatus suites + live-Mongo integration (unique `(tenantId, dedupKey)` index, `updateStatus` set/clear `acceptedRiskExpiresAt`, reopen/history) |
| 6 | Tenant and project isolation | Yes | Route-level cross-tenant negatives (403/404) for findings, scans, policies, notifications, workspace + live-Mongo `list` isolation tests; mixed-tenant `upsertMany` corruption fixed (Defect 14) |
| 7 | Security gate enforcement | Yes | `securityPolicies` routes + `executionOrchestration` release-gate tests (deterministic server-side evaluation, blocked/approved, fail-closed INSUFFICIENT_EVIDENCE on missing rules/evidence) |
| 8 | Scan queue retries + worker recovery | Yes | `securityScanService` (bounded retries, timeout, cancellation) + worker processors (recovery, terminal handling) |
| 9 | Notification delivery + failure tests | Yes | `notificationService` (outbox, attempt cap, honest FAILED, sweeps, retryable-vs-terminal errors) + worker `notification-delivery` processor + `securityNotifications` routes |
| 10 | Frontend component tests | Yes | `web` 16 tests / 5 files, incl. Security Command Center overview/findings/scans/details |
| 11 | Backend-to-database integration tests | Yes | `apps/api/src/tests/db/securityRepos.integration.test.ts` — 14 tests against **live MongoDB** (`mongodb://localhost:27017/premortem_integration_test`) via the new `npm run test:integration` script. Found and fixed three production bugs (Defects 10, 11, 14) |
| 12 | End-to-end scan with an authorized test repository | **Yes — executed inside the worker Docker image** | New live suite `packages/scanners/test/live.integration.test.ts` ran the REAL Semgrep 1.188.0 / Trivy 0.70.0 / Gitleaks 8.21.2 binaries through the production `runScan` path against committed git fixtures: eval() sink detected (exit 1, SARIF parsed), clean tree clean (exit 0), vulnerable lodash@4.17.15 detected (exit 1, CVE-mapped severities), seeded `AKIA…` key detected (exit 1, report parsed). 4/4 passed. Found and fixed two production bugs (Defects 12–13) |

**Unverified live scenarios** (automated tests use controlled doubles):

- Real email delivery through an SMTP/provider API — the provider interface is
  tested with controlled doubles; with no provider configured the outbox
  verifiably moves entries to FAILED with an honest message.
- Real GitHub API calls — covered by a stateful GitHub HTTP stub (Phase 2);
  the live scanner suite uses local git repositories for checkout semantics.
- Live Redis/BullMQ round-trips inside automated tests — processor logic is
  unit-tested; live mongo + redis connectivity was verified in the Phase 2
  live smoke pass below.

## Execution log

2026-12-04 — Phase 3 stabilization + workspace acceptance, unit suites:

```
@premortem/api         → Test Files 26 passed (26), Tests 327 passed (327)
@premortem/web         → Test Files  5 passed (5),  Tests  16 passed (16)
@premortem/worker      → Test Files  9 passed (9),  Tests  59 passed (59)
@premortem/connectors  → Test Files  2 passed (2),  Tests  20 passed (20)
@premortem/scanners    → Test Files  3 passed (3),  Tests  23 passed (23)
@premortem/shared      → Test Files  1 passed (1),  Tests  22 passed (22)
```

2026-12-04 — Phase 3 stabilization, integration (live MongoDB):

```
@premortem/api test:integration → Test Files 1 passed (1), Tests 14 passed (14)
  (securityFindings, securityNotifications, tenants repos against
   mongodb://localhost:27017/premortem_integration_test)
```

2026-12-04 — Phase 3 stabilization, live scanner suite (real binaries in the
worker Docker image `premortem-worker:phase3` — git 2.52.1, semgrep 1.188.0,
trivy 0.70.0, gitleaks 8.21.2; Trivy DB pre-warmed):

```
packages/scanners test:integration → Test Files 1 passed (1), Tests 4 passed (4)
  ✓ live Semgrep scan > detects the eval() fixture through the real binary
  ✓ live Semgrep scan > returns COMPLETED with zero findings on a clean tree
  ✓ live Trivy scan > detects the vulnerable lodash dependency through the real binary
  ✓ live Gitleaks scan > detects the seeded AWS access key through the real binary
```

2026-12-04 — Phase 3 acceptance (superseded by the run above):

```
@premortem/api         → Test Files 24 passed (24), Tests 293 passed (293)
@premortem/web         → Test Files  5 passed (5),  Tests  16 passed (16)
@premortem/worker      → Test Files  7 passed (7),  Tests  47 passed (47)
@premortem/connectors  → Test Files  2 passed (2),  Tests  20 passed (20)
@premortem/scanners    → Test Files  3 passed (3),  Tests  21 passed (21)
@premortem/shared      → Test Files  1 passed (1),  Tests  22 passed (22)
```

2026-12-04 — Phase 3 acceptance, integration (live MongoDB):

```
@premortem/api test:integration → Test Files 1 passed (1), Tests 14 passed (14)
  (securityFindings, securityNotifications, tenants repos against
   mongodb://localhost:27017/premortem_integration_test)
```

2026-12-04 — Phase 2 acceptance (superseded by the run above):

```
@premortem/api         → Test Files 16 passed (16), Tests 172 passed (172) [18.4s]
@premortem/web         → Test Files 4 passed (4),  Tests 12 passed (12)    [2.0s]
@premortem/worker      → Test Files 3 passed (3),  Tests 18 passed (18)    [1.4s]
@premortem/shared      → Test Files 1 passed (1),  Tests 15 passed (15)    [0.8s]
@premortem/connectors  → Test Files 1 passed (1),  Tests 10 passed (10)    [0.6s]
```

## Automated suites

| Workspace | Suite | Kind | Requires services? |
| --- | --- | --- | --- |
| `packages/shared` | role/permission matrix, classification defaults, environment helpers, **Phase 3**: pipeline stage/provider schemas, policy/gate + notification DTOs, scan limits | unit | no |
| `packages/connectors` | SSRF guard (HTTPS-only, allowlist, redirects, timeouts), error taxonomy | unit | no |
| `packages/scanners` | **Phase 3**: hardened CLI runner (shell:false, output caps, kill escalation), SARIF/Gitleaks/Trivy parsers incl. malformed input | unit | no |
| `apps/api` | crypto round-trip, AES-256-GCM secret store | unit | no |
| `apps/api` | classification service (defaults + override) | unit | no (fakes) |
| `apps/api` | auth service (login, lockout, refresh rotation, reuse detection, reset, invitations) | unit | no (in-memory fakes) |
| `apps/api` | RBAC middleware | unit | no |
| `apps/api` | HTTP routes (health, register→CRUD lifecycle, dashboard, classification policy, tenant isolation, RBAC negatives) | supertest | no (in-memory fakes) |
| `apps/api` | security: production config fail-fast, bootstrap gate + concurrency + rollback, session liveness/revocation/suspension, socket auth negatives, pino log redaction | unit + supertest | no (fakes) |
| `apps/api` | **Phase 2**: GitHub connector, integration marketplace, pipeline routes, execution routes, webhook ingestion | supertest | no (fakes) |
| `apps/api` | **Phase 3**: Security Command Center — scan orchestration + retries/timeouts/cancel, findings ingestion/dedup/lifecycle, release gates, notification outbox + delivery | supertest + unit | no (fakes) |
| `apps/api` | **Phase 3 (Task C-11)**: security repos against live MongoDB — finding upsert/dedup, status transitions, overdue/expiry sweeps, retention purge, notification outbox idempotency/claims/terminal states/retention, cross-tenant upsert isolation | integration | **yes — local MongoDB** (`npm run test:integration`) |
| `packages/scanners` | **Phase 3 stabilization (gap 9)**: live scanner suite — real Semgrep/Trivy/Gitleaks binaries through the production `runScan` path against committed git fixtures (eval sink, vulnerable lockfile, seeded secret) | integration | **yes — worker Docker image** (pinned toolchain; Trivy DB pre-warm; `npm run test:integration` in `packages/scanners`) |
| `apps/web` | API client (memory tokens, CSRF, restore, cross-tab sign-out), Login form, unavailable states, execution display helpers, **Phase 3**: Security Command Center components | component (jsdom) | no |
| `apps/worker` | config validation, health server, **Phase 2**: ci-events + scm-processing processors, **Phase 3**: security-scans + notification-delivery processors, retention sweeps | unit | no |

Integration tests that require live MongoDB stay excluded from the default
`npm test` run (see `apps/api/vitest.config.ts`) and execute via
`npm run test:integration` (dedicated `vitest.integration.config.ts`). The
suite uses a dedicated database that is dropped at the start and end of each
run — it never touches the application database. When MongoDB is unavailable
the suite skips itself at runtime (`ctx.skip()` after a real connection
attempt) instead of passing vacuously.

The scanners live suite (`packages/scanners/test/live.integration.test.ts`)
is authoritative only against the pinned worker-image toolchain: each
binary's reported version is checked against the `Dockerfile.worker` pins
(semgrep 1.188.0, trivy 0.70.0, gitleaks 8.21.2) and any mismatch skips
honestly with a console reason — a host install of a different version
(e.g. a snap trivy 0.52.2) never produces misleading pass/fail results.
Binaries can be overridden with `SEMGREP_BIN` / `TRIVY_BIN` /
`GITLEAKS_BIN`, but the version gate still applies.

## Live acceptance pass (real stack, not mocks)

Stack: MongoDB + Redis + API on :4000 + worker on :4002 + web on :5173 (Vite). Phase 1.1 acceptance remains valid (see the Phase 1.1 report). Phase 2 live smoke, all checks passed on 2026-12-04:

1. `/health` reports mongo + redis connected
2. Worker health reports `queues: 12, processors: 2, phase: 2` (scm-processing + ci-events live)
3. Admin login issues access + CSRF tokens
4. Draft pipeline creation (201)
5. Triggering a run on a draft pipeline → 409 CONFLICT (only published pipelines execute)
6. Publishing without enabled integrations → 400 with `provider_missing` issue (honest rejection)
7. `GET /pipelines/:id/executions` → empty persisted history (200)
8. `GET /executions` → tenant-scoped list (200)
9. `GET /executions/exec-does-not-exist` → 404 (no existence leak)
10. Cleanup: smoke pipeline deleted (204)

## Defects found and fixed during execution

1. **`@premortem/shared` ESM export failure** — package.json lacked `"type": "module"`; named imports failed at runtime. Fixed. (Phase 1)
2. **Undefined-field wipe on PATCH** — partial updates wiped untouched fields. Fixed with `utils/omitUndefined.ts`; regression-covered. (Phase 1)
3. **Zod enum literal-type loss** — `assignableRoleSchema` inferred `string`. Fixed with a tuple cast. (Phase 1)
4. **ClassificationRule missing `level`** — added to the interface and all four default policy entries. (Phase 1)
5. **Phase 1.1 defects** — refresh rotation no longer revoked the replaced session; pino `redact` wildcard paths did not match top-level keys; malformed JSON/oversized bodies mapped to 500; VIEWER write-denial not proven on environment routes. All fixed with regression tests. See `docs/PHASE_1_1_SECURITY_REVIEW.md`. (Phase 1.1)
6. **BullMQ blocking-command rejection in the worker** — the shared ioredis client used `maxRetriesPerRequest: 1`, which BullMQ rejects for worker connections ("Your redis options maxRetriesPerRequest must be null"). Fixed to `maxRetriesPerRequest: null` in `apps/worker/src/index.ts`. (Phase 2)
7. **Stage provider semantics** — publish validation keys on the connector id, but execution initially resolved providers by integration record id; the first execution test exposed it. Fixed via `loadProvider(tenantId, connectorId)` resolving the tenant's enabled integration record. (Phase 2)
8. **GitHub dispatch returns no run id** — `workflow_dispatch` returns 204; execution now discovers the run by polling `listRuns` and matching workflow id + dispatch time (no invented run ids). (Phase 2)
9. **React Flow v13 typings** — `NodeProps` takes the node type (not data), `useNodesState` is generic over node type, `OnNodesChange` receives a `NodeChangeset` (not `NodeChange[]`), `NodeTypes` needs a cast. All fixed in the pipeline builder. (Phase 2)
10. **Mongo `$set`/`$setOnInsert` path conflicts broke every new-finding ingestion** — `securityFindings.upsertMany` listed `scanId`, `severity`, and `commitSha` in both `$set` and `$setOnInsert`; MongoDB rejects an upsert insert when a path appears in both operators ("Updating the path 'scanId' would create a conflict at 'scanId'"), and the Mongoose timestamps plugin's injected `updatedAt` ($set) collided with the explicit `$setOnInsert.updatedAt` the same way. Every new finding would have failed with `MongoBulkWriteError` in production. Caught by the new live-MongoDB integration suite (Task C item 11); fixed by removing the duplicated paths — `$set` now owns `scanId`/`severity`/`commitSha`, the timestamps plugin owns `createdAt`/`updatedAt`. (Phase 3)
11. **Unique-index behaviour is asynchronous and was invisible to the in-memory fakes** — the integration suite initially ran against a freshly dropped database in which Mongoose had not yet rebuilt the `(tenantId, dedupKey)` indexes, so duplicate notification inserts slipped through and the idempotency test failed honestly. The suite now rebuilds and awaits the indexes (`Model.init()`) after the drop. The same startup race exists in production: unique indexes backing idempotency (A1/A2/B3/B7) are built asynchronously when models compile — see `ARCHITECTURE_DECISIONS.md` for the recorded hardening recommendation. (Phase 3)
12. **Semgrep exits 0 on warning-severity findings** — `semgrep scan` exits 1 only for error-severity rules by default; rules like `eval-detected` are warning-level, so a scan that genuinely found code-execution sinks reported exit 0 ("clean") while the SARIF carried results. Caught by the gap-9 live suite; fixed by adding `--error` to the fixed Semgrep argv so exit 1 means "findings present" at every severity. (Phase 3 stabilization)
13. **Gitleaks false-cleans non-git directories** — `gitleaks detect --source <dir>` requires a git repository: on a plain directory it prints "not a git repository" but exits 0 with "no leaks found", which our exit-code mapping would have persisted as a clean scan. Caught by the gap-9 live suite; fixed by adding `--no-git`, which scans the checked-out tree as plain files (also removes history noise — matching the "scan this commit" pipeline semantics). (Phase 3 stabilization)
14. **Mixed-tenant `upsertMany` collapsed every row into one tenant** — `SecurityFindingRepo.upsertMany` keyed all operations on `items[0].tenantId`, so any batch spanning tenants silently wrote rows under the first item's tenant — a cross-tenant data-corruption bug invisible to the in-memory fakes. Caught by the live-Mongo integration suite ("list isolates findings between tenants"); fixed by keying preload maps, filters, and reopen filters per item `(tenantId, dedupKey)`. (Phase 3 stabilization)
