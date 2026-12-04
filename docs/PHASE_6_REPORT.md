# Phase 6 Report — Monitoring, Logs, Incidents and Dependency Health

- **Branch:** `feature/phase6` (NOT merged — no commit/push performed without instruction)
- **Scope:** Phase 6 only. No Phase 3/4/5/7 modules were modified.
- **Status:** COMPLETE — all six modules implemented, documented and tested.
- **Date:** 2026-12-04

## 1. Summary

Phase 6 delivers the observability backbone of Pre-Mortem AI: application
monitoring, centralized structured logs, incident management, dependency
health, read-only workflow observability, and an alerting/notification
pipeline. Everything is tenant-scoped and RBAC-gated through the existing
auth layer, persists via MongoDB repositories (TTL-aware), and is exposed as
versioned `/api/v1` endpoints consumable by Phase 4 Risk Intelligence and
Phase 7 Copilot. No dummy data is produced anywhere: every view renders real
ingested data, honest empty states, or an explicit "unavailable" status
(Phase 5 deployment events).

## 2. Modules completed

### Module 1 — Application Monitoring
- `POST /api/v1/monitoring/events` ingestion (PUSH source; batch, tenant- and
  project-validated) for `healthcheck`, `availability`, `responseTimeMs`,
  `errorRate`, `errorCount`, `cpuPercent`, `memoryPercent`,
  `requestsPerMinute`.
- Derived per-service health snapshots (`UP`/`DEGRADED`/`DOWN`/`UNKNOWN`):
  healthcheck failures (3 consecutive → DOWN), availability averages
  (≥99.9% UP, ≥95% DEGRADED, else DOWN), p50 response time, error rate.
- Monitoring history with metric/service/project/time filters and pagination.
- Resource usage metrics are supported by the schema and UI; values appear
  only when a connected data source provides them (no collector is wired yet).
- Configurable alert thresholds via alert rules (Module 6).

### Module 2 — Centralized Logs
- `POST /api/v1/logs/ingest` batch ingestion with project/environment
  association, request and correlation IDs, producer timestamps.
- Search: severity, service, project, environment, free-text, from/to
  timestamp range, pagination.
- Request-centric correlation view (`/logs/by-request/:requestId`).
- Retention TTL boundary computed at ingestion (`expiresAt`), default 30 days.
- **Sensitive-data redaction before persistence** (`utils/redaction.ts`):
  JWT, Bearer/Basic auth, key=value secrets, JSON-style secrets, PEM private
  keys, AWS/GitHub/Slack tokens, high-entropy hex/base64 blobs; sensitive-key
  structured fields redacted wholesale. Entries are flagged `redacted` and
  the ingestion response reports redaction counts.
- Error investigation via severity filtering and request-id correlation.

### Module 3 — Incident Management
- Automatic creation from firing alert rules (dedup by alert id; severity
  mapped CRITICAL→CRITICAL, WARNING→HIGH, else LOW; priority P1 for
  CRITICAL, else P2), plus manual creation.
- State machine: `OPEN → ACKNOWLEDGED → INVESTIGATING → RESOLVED → CLOSED`
  (ACCEPTED ↔ INVESTIGATING, RESOLVED → CLOSED); invalid transitions return
  400 with the transition table in the error message.
- Owner assignment/unassignment with assignee existence validation.
- Immutable timeline events (CREATED, STATUS_CHANGED, OWNER_ASSIGNED,
  COMMENT, EVIDENCE_ADDED, ROOT_CAUSE_ADDED/UPDATED, …) with audit-log
  entries for every mutation.
- Comments (blocked on CLOSED), evidence attachments that **must reference
  records existing inside the same tenant** (logs, monitoring events,
  dependency checks, pipeline executions).
- Root-cause analysis records with explicit `HYPOTHESIS` vs `CONFIRMED`
  type — confirmed causes must be promoted explicitly; hypotheses are never
  presented as confirmed.

### Module 4 — Dependency Health
- Dependencies of kind `HTTP`, `DATABASE`, `JOB`, `INTEGRATION` with
  `dependsOn` impact relationships.
- On-demand checks (`POST /:dependencyId/check`) and worker-driven sweeps;
  status mapping: 2xx→UP, 4xx→DEGRADED, 5xx/transport error→DOWN;
  `consecutiveFailures` counter (reset on UP, unchanged on DEGRADED).
- **SSRF safeguards:** HTTPS required (plain HTTP permitted only for
  loopback when explicitly enabled), hostname allowlist
  (`DEPENDENCY_CHECK_ALLOWED_HOSTS`) checked before loopback allowance,
  per-check timeout. Arbitrary network targets are rejected at registration
  and check time.
- DATABASE/JOB dependencies without a connected authorized collector report
  `UNKNOWN` honestly; INTEGRATION dependencies derive from the integration's
  own connection status.
- Check history with retention TTL; failure history via `consecutiveFailures`
  and per-check records.

### Module 5 — Workflow Observability (read-only)
- `GET /monitoring/workflows` — existing pipeline executions (Phase 2),
  filterable by status, with stage failure counts, retry visibility
  (`attempts`), durations and correlated log counts.
- `GET /monitoring/workflows/:executionId` — execution detail with stage
  summaries.
- Pipeline orchestration is untouched; no execution may be created through
  monitoring endpoints.
- Phase 5 deployment events: `GET /monitoring/deployments/status` returns
  `{ available: false, reason: "Phase 5 deployment events are not
  implemented yet — no deployment data source is connected." }` — never
  fabricated.

### Module 6 — Alerts and Notifications
- Alert rules: scope (global/project/environment), metric, operator,
  threshold, evaluation window, severity, notification channels, suppression
  window.
- Worker sweep evaluates rules over real ingested monitoring events
  (aggregated per window); dedup key = rule + scope + window bucket
  (`evaluationCount` increments on repeat firing); re-firing only after
  RESOLVED/expired suppression.
- Automatic incident creation from fired alerts; resolve-on-clear for
  non-suppressed alerts; suppression and acknowledgment endpoints
  (both reject RESOLVED alerts).
- Notification routing (EMAIL/SLACK/TEAMS/WEBHOOK) → per-channel delivery
  records with PENDING/SENT/FAILED/RETRYING/SKIPPED states, exponential
  backoff (base 30s, max 3 attempts), delivery status and retry history
  endpoints. Inactive-alert deliveries fail honestly instead of pretending
  success. All alert mutations are audit-logged.

## 3. Files added / modified

### New files
| File | Purpose |
| --- | --- |
| `apps/api/src/routes/monitoring.ts` | Monitoring + workflow observability + deployment-status endpoints |
| `apps/api/src/routes/logs.ts` | Log ingestion/search/by-request endpoints |
| `apps/api/src/routes/incidents.ts` | Incident CRUD/comments/evidence/root-causes endpoints |
| `apps/api/src/routes/alerts.ts` | Alert rules/alerts/acknowledge/suppress/deliveries endpoints |
| `apps/api/src/routes/dependencies.ts` | Dependency CRUD/check/checks endpoints |
| `apps/api/src/services/monitoringService.ts` | Ingestion + health snapshot derivation |
| `apps/api/src/services/logService.ts` | Ingestion, redaction, search, correlation |
| `apps/api/src/services/incidentService.ts` | State machine, timeline, evidence, RCA |
| `apps/api/src/services/dependencyService.ts` | Dependency checks with SSRF guards |
| `apps/api/src/services/alertService.ts` | Rule evaluation, dedup, auto-incidents, routing |
| `apps/api/src/services/notificationService.ts` | Delivery state machine with retry/backoff |
| `apps/api/src/utils/redaction.ts` | Sensitive-data redaction (text + structured) |
| `packages/shared/src/schemas/observability.ts` | Phase 6 request/response schemas |
| `apps/web/src/pages/Monitoring.tsx` | Health/history/workflows tabs + deployment banner |
| `apps/web/src/pages/Logs.tsx` | Search, severity filters, request-id drill-down |
| `apps/web/src/pages/Incidents.tsx`, `IncidentDetail.tsx` | Incident list/detail, timeline, comments, evidence, RCA |
| `apps/web/src/pages/Alerts.tsx` | Rules, active alerts, acknowledge/suppress, deliveries |
| `apps/web/src/pages/Dependencies.tsx` | Dependency list, checks, SSRF-safe management |
| `apps/api/src/tests/services/*.test.ts` (6 files) | 47 service-level tests |
| `apps/api/src/tests/routes/observability.routes.test.ts` | 8 end-to-end API tests |
| `apps/web/src/pages/Monitoring.test.tsx` | 4 frontend workflow tests |

### Modified files
| File | Change |
| --- | --- |
| `packages/shared/src/enums.ts` | Phase 6 enums: LOG_SEVERITIES, MONITORING_METRICS, HEALTH_STATUSES, DEPENDENCY_KINDS, INCIDENT_* , ROOT_CAUSE_TYPES, EVIDENCE_KINDS, ALERT_*, NOTIFICATION_*, INCIDENT_TRANSITIONS |
| `packages/shared/src/permissions.ts` | Added `monitoring:write`, `alert:write` (additive) |
| `packages/shared/src/roles.ts` | Granted the two new permissions to SUPER_ADMIN and ADMIN matrices (additive) |
| `packages/shared/src/types.ts` | Phase 6 DTOs (MonitoringEventDTO, ServiceHealthDTO, LogEntryDTO, IncidentDTO, AlertDTO, DependencyDTO, WorkflowExecutionDTO, DeploymentStatusDTO, …) |
| `packages/shared/src/index.ts` | Exports for the above |
| `apps/api/src/db/models.ts` | Mongoose models: MonitoringEvent, ServiceSnapshot, LogEntry, AlertRule, Alert, NotificationDelivery, Incident, Dependency, DependencyCheck (+ tenant-scoped indexes) |
| `apps/api/src/db/repos.ts` | Mongo repository implementations for all Phase 6 collections |
| `apps/api/src/repos.ts` | Record types + repo interfaces (`MonitoringEventRepo`, `LogRepo`, `AlertRepo`, …) |
| `apps/api/src/app.ts` | Mounted 5 new routers at `/api/v1/{monitoring,logs,incidents,alerts,dependencies}` |
| `apps/api/src/config.ts` | Phase 6 env vars (see §6) |
| `apps/api/src/workerSupport.ts` | Exported Phase 6 services to the worker |
| `apps/worker/src/queues.ts`, `processors.ts`, `index.ts`, `healthServer.ts`, `config.ts` | Added `monitoring-correlation`, `dependency-checks`, `notification-delivery` processors; alert/dependency sweep loop; health server reports `phase: 6`, `processors: 5` |
| `apps/worker/.env.example`, `apps/api/.env.example` | Documented Phase 6 env vars |
| `apps/web/src/App.tsx` | Routes for the 6 new pages |
| `apps/web/src/components/AppShell.tsx` | Nav entries (Monitoring, Logs, Incidents, Alerts, Dependencies) |
| `apps/web/src/pages/UnavailablePage.tsx` | Removed the Incidents placeholder (now implemented) |
| `apps/api/src/tests/helpers/fakeDb.ts` | In-memory implementations of Phase 6 repos for tests |
| `apps/worker/src/processors.test.ts`, `healthServer.test.ts` | Phase 6 worker tests |

## 4. Database models (MongoDB, tenant-scoped)

- **MonitoringEvent** — tenant/project/environment/service/metric/value/source/occurredAt; indexes `(tenant, project, occurredAt)`, `(tenant, metric, occurredAt)`; `expiresAt` retention TTL.
- **ServiceSnapshot** — tenant/project/environment/service/status/availability/errorRate/responseTimeP50Ms/lastEventAt.
- **LogEntry** — tenant/project/environment/service/severity/message/fields/requestId/correlationId/source/redacted; indexes `(tenant, timestamp)`, `(tenant, environment, timestamp)`, `(tenant, severity, timestamp)`; `expiresAt` TTL.
- **AlertRule** — tenant/project/environment scope, metric, operator, threshold, windowSeconds, severity, channels, suppressionWindowSeconds, enabled.
- **Alert** — tenant, ruleId, dedupKey, status, evaluationCount, firstFiredAt/lastFiredAt, summary, relatedIncidentId, acknowledgedBy/At, suppressUntil.
- **NotificationDelivery** — tenant/alert/channel/status/attempts/lastError/nextAttemptAt/sentAt.
- **Incident** — tenant/project, title/description, severity/priority/status/source, owner, alertIds, timeline (embedded, append-only), comments (embedded), evidence (embedded, tenant-validated refs), rootCauses (embedded, type HYPOTHESIS|CONFIRMED).
- **Dependency / DependencyCheck** — kind (HTTP/DATABASE/JOB/INTEGRATION), url/integrationId, dependsOn, status, consecutiveFailures, check history with TTL.

## 5. API surface (`/api/v1`)

| Endpoint | Method | Permission | Purpose |
| --- | --- | --- | --- |
| `/monitoring/events` | POST | monitoring:write | Ingest monitoring samples |
| `/monitoring/health` | GET | monitoring:read | Current service health |
| `/monitoring/history` | GET | monitoring:read | Paginated monitoring events |
| `/monitoring/services/:service` | GET | monitoring:read | Per-service history |
| `/monitoring/workflows` | GET | monitoring:read | Read-only pipeline executions |
| `/monitoring/workflows/:executionId` | GET | monitoring:read | Execution + stage summaries |
| `/monitoring/deployments/status` | GET | monitoring:read | Honest Phase 5 unavailability |
| `/logs/ingest` | POST | monitoring:write | Ingest logs (redacted) |
| `/logs` | GET | monitoring:read | Search logs |
| `/logs/by-request/:requestId` | GET | monitoring:read | Request-id correlation |
| `/logs/:logId` | GET | monitoring:read | Single entry |
| `/incidents` | GET/POST | monitoring:read / alert:write | List / create |
| `/incidents/:incidentId` | GET/PATCH | monitoring:read / alert:write | Get / transition, assign, update |
| `/incidents/:incidentId/comments` | POST | alert:write | Add comment |
| `/incidents/:incidentId/evidence` | POST | alert:write | Attach tenant-validated evidence |
| `/incidents/:incidentId/root-causes` | POST | alert:write | Add RCA (HYPOTHESIS default) |
| `/incidents/:incidentId/root-causes/:rootCauseId` | PATCH | alert:write | Update/promote RCA |
| `/alerts/rules` | GET/POST | alert:read / alert:write | List / create rules |
| `/alerts/rules/:ruleId` | GET/PATCH/DELETE | alert:read / alert:write | Manage a rule |
| `/alerts` | GET | alert:read | Active alerts |
| `/alerts/:alertId` | GET | alert:read | Alert detail |
| `/alerts/:alertId/acknowledge` | POST | alert:write | Acknowledge |
| `/alerts/:alertId/suppress` | POST | alert:write | Suppress until a time |
| `/alerts/:alertId/deliveries` | GET | alert:read | Notification delivery history |
| `/dependencies` | GET/POST | monitoring:read / monitoring:write | List / register |
| `/dependencies/:dependencyId` | GET/PATCH/DELETE | monitoring:read / monitoring:write | Manage |
| `/dependencies/:dependencyId/check` | POST | monitoring:write | Run a check now |
| `/dependencies/:dependencyId/checks` | GET | monitoring:read | Check history |

Roles: SUPER_ADMIN and ADMIN hold all Phase 6 permissions; VIEWER holds
read-only access (`monitoring:read`, `incident:read`, `alert:read`). Every
route uses the existing `requirePermission` + tenant-context middleware; all
repositories filter by tenant, and ingestion validates that referenced
projects belong to the caller's tenant.

## 6. Environment variables

**API (`apps/api/.env.example`):**
- `LOG_RETENTION_DAYS` (default 30)
- `METRIC_RETENTION_DAYS` (default 90)
- `DEPENDENCY_CHECK_RETENTION_DAYS` (default 90)
- `DEPENDENCY_CHECK_ALLOWED_HOSTS` (default `localhost,127.0.0.1`) — SSRF allowlist
- `DEPENDENCY_CHECK_TIMEOUT_MS` (default 10000)
- `NOTIFICATION_WEBHOOK_URL` (optional) — WEBHOOK channel delivery target

**Worker (`apps/worker/.env.example`):**
- `OBSERVABILITY_SWEEP_INTERVAL_SECONDS` (default 60)
- Same retention/allowlist/timeout values (mirrored) plus `NOTIFICATION_WEBHOOK_URL`

## 7. Test results (actual)

| Suite | Result |
| --- | --- |
| API `vitest run` (23 files) | **227 / 227 passed** |
| — Phase 6 service tests (6 files) | 47 passed (ingestion, tenant isolation, project authz, redaction, alerts+dedup, incident lifecycle, dependency checks) |
| — Phase 6 API tests (`observability.routes.test.ts`) | 8 passed (end-to-end incl. RBAC + SSRF) |
| Worker `vitest run` (3 files) | **26 / 26 passed** (includes alert evaluation, dependency sweep, delivery retry/recovery processors) |
| Web `vitest run` (5 files) | **16 / 16 passed** (includes 4 new Monitoring page workflow tests) |
| `tsc --noEmit` — api, web, worker, shared | **clean** |
| `tsc --noEmit` — connectors | 1 pre-existing error: `http.test.ts(68): TS2339 'mock'` — file untouched by Phase 6 (see §10) |
| Web production build (`vite build`) | Success (139 modules) |

Baseline was 172 API / 18 worker / 12 web tests (Phase 2 state); Phase 6 adds
+55 / +8 / +4. All existing regression tests remain green.

## 8. Issues fixed during implementation/verification

1. **Test/type boundary:** services type inputs as `z.infer<>` (output types),
   so schema-defaulted fields (`source`, `dependsOn`, `priority`, `type`,
   `evidence`) are required at the service boundary — test fixtures updated
   and the convention documented in tests.
2. **Redaction semantics:** the redaction count in the ingest response counts
   redaction *hits* (message + each sensitive structured field), not entries;
   tests corrected to assert the documented behavior. Prose like
   `password hunter2` is intentionally not matched (key=value patterns
   require `password=`/`password:`) to avoid false positives.
3. **SSRF test:** plain-HTTP to an *allowlisted* host is permitted by design
   when loopback allowance is enabled; strict-mode instance
   (`allowLocalhost: false`) now asserts the guard.
4. Cascade failure in the API test (log id never captured when an earlier
   assertion failed) eliminated by fixing the root assertion.

## 9. Known gaps / partial items (honest)

1. **Notification transports:** only the WEBHOOK channel has a delivery
   target (`NOTIFICATION_WEBHOOK_URL`). EMAIL/SLACK/TEAMS deliveries are
   recorded with correct retry/backoff semantics but have no connected
   transport yet — they fail honestly after max attempts rather than faking
   success.
2. **Collectors:** monitoring/log ingestion works via API (PUSH); automatic
   collector integrations (e.g. scraping CI job logs into the log store) are
   not wired yet.
3. **Resource-usage metrics** (`cpuPercent`, `memoryPercent`) are supported
   by schema/UI but no connected data source provides them yet.
4. **DATABASE/JOB dependency checks without an authorized collector** report
   UNKNOWN by design (no credential-bearing probes implemented).
5. **Phase 5 deployment events** — reported as unavailable, by requirement.
6. **Swagger (`openapi.json`) is stale** — it documents Phase 1 only (this
   predates Phase 6; Phase 2 routes were never added either). Phase 6 APIs
   are documented in this report and in the shared zod schemas.
7. **Workflows tab is execution-level** (status, failed-stage count,
   duration, log count); per-stage detail remains on the existing Execution
   detail page via link.

## 10. Security and compatibility

- **Tenant isolation:** every service call and repository query is
  tenant-scoped; ingestion rejects foreign project references (tested).
- **RBAC:** new permissions are additive; VIEWER is read-only for all
  observability surfaces (tested end-to-end, 403 on writes).
- **SSRF:** dependency URL checks require HTTPS, allowlist hostnames, and
  explicit loopback opt-in; guarded at registration and check time (tested,
  including `169.254.169.254` metadata-style targets).
- **Redaction:** applied server-side before persistence; stored records are
  the redacted copies (tested for structured fields and key=value secrets).
- **Backward compatibility:** all shared-package changes are additive (new
  enums, DTOs, permissions); no existing schema, contract or route was
  removed. Existing auth/session/pipeline behavior untouched and
  regression-green.
- **Pre-existing issue (not introduced here):** `packages/connectors`
  typecheck fails on `src/http.test.ts(68,28)` (TS2339 on `vi.mocked`
  mock typing). Left untouched per development boundaries.

## 11. Dependencies on other phases

- **Phase 2:** workflow observability reads existing pipeline executions
  read-only; no orchestration changes.
- **Phase 4 (Risk Intelligence):** consume monitoring/log/incident evidence
  via `monitoring:read`/`incident:read` endpoints; Phase 4 modules were not
  modified.
- **Phase 5 (Deployments):** reserved integration point
  (`/monitoring/deployments/status`) currently returns honest unavailability.
- **Phase 7 (Copilot):** read-only evidence endpoints (health, recent
  events, log search, incident history, dependency status) are ready.
- **Phase 8:** secret-store/KMS and notification transport hardening remain
  future work.

## 12. Merge/conflict risks for the parallel developer

- `packages/shared/src/{permissions,roles,enums,types,index}.ts` are modified
  additively — the Phase 3/4 developer may touch the same files; conflicts,
  if any, should be additive-on-additive.
- `apps/api/src/app.ts` (route mounts) and `apps/worker/src/{queues,
  index,processors}.ts` are shared wiring points.
- `docs/DEVELOPMENT_STATUS.md` was updated additively.
- No changes were made to Phase 3/4/5 modules, `packages/connectors`, or any
  other developer's branch.

## 13. Recommended next steps

1. Wire a real notification transport (webhook target validated; EMAIL/SLACK
   connectors pending).
2. Connect authorized collectors for logs/metrics (connector-based) to
   populate resource-usage metrics.
3. Regenerate the OpenAPI document to cover Phases 2–6.
4. Coordinate merge of `feature/phase6` with Developer 1's branch; run the
   full suite again after merge.
5. Phase 7 Copilot can start consuming the read-only evidence endpoints.
