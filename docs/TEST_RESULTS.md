# Test Results

Status: **executed and passing** — Node v26.14.0, npm 11.21.3, 2026-12-04 (Phase 2 complete, Phase 1.1 hardened).

## Summary

| Workspace | Files | Tests | Result |
| --- | --- | --- | --- |
| `packages/shared` | 1 | 15 | 15 passed |
| `packages/connectors` | 1 | 10 | 10 passed |
| `apps/api` | 16 | 172 | 172 passed |
| `apps/web` | 4 | 12 | 12 passed |
| `apps/worker` | 3 | 18 | 18 passed |
| **Total** | **25** | **227** | **227 passed, 0 failed** |

`npm run typecheck` is clean across all five workspaces; the web production build (`vite build`, 132 modules) also passes.

## Automated suites

| Workspace | Suite | Kind | Requires services? |
| --- | --- | --- | --- |
| `packages/shared` | role/permission matrix, classification defaults, environment helpers | unit | no |
| `packages/connectors` | SSRF guard (HTTPS-only, allowlist, redirects, timeouts), error taxonomy | unit | no |
| `apps/api` | crypto round-trip, AES-256-GCM secret store | unit | no |
| `apps/api` | classification service (defaults + override) | unit | no (fakes) |
| `apps/api` | auth service (login, lockout, refresh rotation, reuse detection, reset, invitations) | unit | no (in-memory fakes) |
| `apps/api` | RBAC middleware | unit | no |
| `apps/api` | HTTP routes (health, register→CRUD lifecycle, dashboard, classification policy, tenant isolation, RBAC negatives) | supertest | no (in-memory fakes) |
| `apps/api` | security: production config fail-fast | unit | no |
| `apps/api` | security: bootstrap gate + concurrency + rollback | unit + supertest | no (fakes) |
| `apps/api` | security: session liveness, revocation, expiry, suspension, rate limit, malformed input | supertest | no (fakes) |
| `apps/api` | security: WebSocket handshake auth negatives | unit | no |
| `apps/api` | security: pino log redaction | unit | no |
| `apps/api` | **Phase 2**: GitHub connector behavior (stateful GitHub HTTP stub) | unit | no |
| `apps/api` | **Phase 2**: integration marketplace routes (CRUD, masked credentials, catalog, cross-tenant negatives) | supertest | no (fakes) |
| `apps/api` | **Phase 2**: pipeline routes (CRUD, publish gate, version snapshots, duplicate/archive, validation issues) | supertest | no (fakes) |
| `apps/api` | **Phase 2**: execution routes (trigger/sync/cancel, run discovery, cross-tenant, honest errors; stateful GitHub Actions stub) | supertest | no (fakes) |
| `apps/api` | **Phase 2**: webhook ingestion (HMAC verify, dedup, persistence, metadata) | supertest | no (fakes) |
| `apps/web` | API client (memory tokens, CSRF, restore, cross-tab sign-out), Login form, unavailable states, execution display helpers | component (jsdom) | no |
| `apps/worker` | config validation, health server, **Phase 2**: ci-events + scm-processing processors (re-poll, idempotency, retry policy, terminal handling) | unit | no |

Integration tests that require live MongoDB/Redis are marked with `test:integration` and stay excluded from the default `npm test` run.

## Execution log (2026-12-04)

```
@premortem/api         → Test Files 16 passed (16), Tests 172 passed (172) [18.4s]
@premortem/web         → Test Files 4 passed (4),  Tests 12 passed (12)    [2.0s]
@premortem/worker      → Test Files 3 passed (3),  Tests 18 passed (18)    [1.4s]
@premortem/shared      → Test Files 1 passed (1),  Tests 15 passed (15)    [0.8s]
@premortem/connectors  → Test Files 1 passed (1),  Tests 10 passed (10)    [0.6s]
```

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
