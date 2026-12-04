# Phase 3 Implementation Report — Security Command Center

Status: **COMPLETE — accepted 2026-12-04**, extended 2026-12-04 by the
**Part A stabilization pass (10 gap fixes)** and the **native
DefectDojo-like Security Workspace (Part B)** on `feature/phase3-security`.
Scope: Scanner SDK (Semgrep/Trivy/Gitleaks), automated scan orchestration,
findings ingestion with dedup and lifecycle, the Security Command Center
frontend, activated pipeline scan stages, security policies with
deterministic release gates, outbox-backed security notifications,
operational controls, a full executed test pass with honest acceptance
recording, and a vulnerability-management workspace that replaces the
DefectDojo dependency.

Existing Phase 1/1.1/2 functionality was preserved throughout — no existing
UI, schema, or behavior was replaced.

## What was built

### B1 — Scanner connectors (Semgrep/Trivy/Gitleaks) in a new SDK workspace

`packages/scanners` (`@premortem/scanners`):

- Adapters for **Semgrep (SAST)**, **Trivy (SCA)**, **Gitleaks (secrets)**:
  CLI detection, argument construction, exit-code mapping, JSON/SARIF parsing.
- Hardened subprocess runner: `shell: false`, environment whitelist, stdout/
  stderr caps, timeout with SIGTERM → SIGKILL escalation (ADR-020).
- Findings normalization + secret-evidence redaction before data leaves the
  package. Architecture guide: `docs/SECURITY_SCANNER_ARCHITECTURE.md`.

### B2 — Automated scan orchestration

- `apps/api/src/services/securityScanService.ts`: scan CRUD (tenant-scoped),
  trigger, poll, cancel, and stale-scan recovery; bounded queueing.
- Worker `security-scans` processor executes queued scans through the scanner
  SDK (concurrency 1) and persists honest outcomes (COMPLETED/FAILED/
  TIMED_OUT/INCOMPLETE/CANCELLED).
- `apps/api/src/routes/securityScans.ts` + `securityFindings.ts` mounted under
  `/api/v1/security`.

### B3 — Findings ingestion, dedup, lifecycle

- JSON/SARIF ingestion normalizes scanner output into findings; ingestion is
  idempotent (per-scan `findingsIngestedAt` marker).
- Dedup keyed on a unique `(tenantId, dedupKey)` index — re-reports bump
  `lastSeenAt`, never clone (ADR-021).
- Lifecycle: OPEN → CONFIRMED/FIXED/WONT_FIX/FALSE_POSITIVE with accepted-risk
  expiry deadlines; every transition audited.
- Limits: MAX_FINDINGS / MAX_INGEST_FINDINGS (10k), evidence redaction and
  500-char cap, repository/branch/commit tracking.

### B4 — Security Command Center frontend

`apps/web/src/pages/Security*`: overview (severity/status metrics), scans
(run history with honest statuses), findings (filters, status transitions,
accepted-risk expiry), policies (CRUD + gate results).

### B5 — Pipeline scan stages activated

SAST / SCA / SECRET_SCAN pipeline stages are publishable and executable:
stage dispatch creates a scan, the execution follows it through the worker,
and sync maps scan outcomes back to stage status. `STAGE_AVAILABILITY` in
`packages/shared` now marks these stages available; providers remain optional
(validated only when configured). Web `PipelineDetail` gained scan-stage
editors.

### B6 — Security policies + deterministic release gates

- `SecurityPolicy` model/repo/service with per-tenant (optionally per-project)
  rules: `MAX_FINDINGS` (severity threshold) and `BLOCK_SECRET`.
- Gate evaluation is server-side only and deterministic: it computes rule
  results from persisted evidence (`countOpenByRepository`, secret findings)
  and returns blocked/approved with per-rule detail. Clients never submit a
  verdict (ADR-023).
- DEPLOYMENT pipeline stages dispatch the release gate; policy/gate routes
  under `/api/v1/security/policies`. Guide: `docs/SECURITY_POLICY_GUIDE.md`.

### B7 — Security notifications (outbox + real provider path)

- `SecurityNotificationService` records alert events (CRITICAL_FINDING,
  SECRET_DETECTED, SCAN_FAILED, GATE_BLOCKED, REMEDIATION_OVERDUE,
  ACCEPTED_RISK_EXPIRY) as durable outbox entries, deduplicated per
  (tenantId, dedupKey), with recipient resolution by role (SUPER_ADMIN /
  ORG_ADMIN / SECURITY_ENGINEER, cap 20).
- Delivery: worker `notification-delivery` processor claims PENDING entries,
  calls the real `EmailProvider`, and marks SENT **only after the provider
  accepts**; bounded attempts (3) then honest FAILED with `lastError`. With
  no provider configured, entries honestly reach FAILED — never silently
  "sent" (ADR-022). A staleness sweep re-enqueues stuck PENDING entries.
- Hooks in the findings/scans/gate services trigger alerts; GET route under
  `/api/v1/security/notifications`.

### B8 — DefectDojo adapter — documented deferral

Optional item deferred by decision with rationale and a concrete
implementation path in `docs/DEFECTDOJO_DEFERRAL.md` (ADR-024). No adapter
code was fabricated without a verifiable target.

### B9 — Operational controls

- Limits: MAX_FINDINGS 10k, evidence 500 chars, scanner output 16 MiB,
  scanner timeout 15 min, ingestion cap 10k, scan worker concurrency 1.
- Redaction: secret evidence redacted in the SDK before persistence; pino
  redaction covers secrets in logs.
- Retention: worker daily sweep purges findings last seen > 90 days and
  terminal (SENT/FAILED) notifications > 30 days, tenant-scoped and audited
  (ADR-025); env-configurable (`FINDINGS_RETENTION_DAYS`,
  `NOTIFICATION_RETENTION_DAYS`).
- Audit: every scan/finding/policy/notification action writes an audit
  record.

## Part A — Phase 3 stabilization (10 gap fixes)

Follow-up pass resolving the ten recorded Phase 3 gaps. Each fix is
regression-covered; details per item:

1. **Git checkout credential exposure through process arguments** — the
   worker no longer passes credentials in argv. Checkouts use a per-run
   0600 git config file referenced via `-c include.path=<cfgPath>` with an
   `extraHeader = Authorization: Bearer <token>`, plus
   `GIT_TERMINAL_PROMPT=0`. Secrets never appear in `ps` output.
2. **Worker Docker image missing scanner binaries or workspaces** —
   `infrastructure/docker/Dockerfile.worker` now ships a pinned,
   checksum-verified toolchain (git, semgrep 1.188.0, trivy 0.70.0,
   gitleaks 8.21.2) and all workspace packages; `npm ci --omit=dev` runs at
   build time; the container runs as `node`. Notable findings: several
   Trivy releases (v0.52.x–v0.65.x) publish no `Linux-64bit.tar.gz` assets
   (v0.52.2 has source only), and the image's `NODE_ENV=production` makes
   npm silently omit devDependencies (`--include=dev` is needed for
   in-image test runs).
3. **Scan completion before findings ingestion must be durable** —
   `securityScanArtifacts` are now persisted *before* the scan is marked
   COMPLETED; artifact creation is an upsert on `(tenantId, scanId)`; the
   queue payload carries `{scanId, tenantId}` so recovery can re-ingest
   without re-running the scanner.
4. **Gate must never PASS when mandatory rules/evidence are absent** — gate
   evaluation is fail-closed: no applicable policies → INSUFFICIENT_EVIDENCE;
   `REQUIRE_SCAN` stages need `findingsIngestedAt` when `findingsCount > 0`
   (a completed scan with un-ingested findings is not passable evidence).
5. **Findings linked to the exact repository and commit** — findings carry
   `repository`, `branch` and `commitSha`; scans record the checked-out
   `headSha`; `upsertMany` refreshes `commitSha`/`scanId` on re-reports.
6. **Scanner queue retry/recovery/timeout** — `security-scans` jobs get
   attempts + exponential backoff; worker recovery sweeps re-enqueue stale
   scans (bounded by `MAX_SCAN_RECOVERY_ATTEMPTS`) and re-ingest completed
   scans whose findings were never ingested.
7. **Tenant/project authorization gaps** — all seven security routers
   enforce `security:read`/`security:write`; services resolve every record
   via `findByTenantAndId`; project ownership is validated on
   project-scoped resources. The live-Mongo suite exposed and we fixed a
   real cross-tenant bug: `SecurityFindingRepo.upsertMany` keyed *all* items
   in a mixed-tenant batch on `items[0].tenantId`, silently writing rows
   under the wrong tenant — now keyed per item `(tenantId, dedupKey)`.
8. **Secret redaction, audit logging, credential management** — secret
   evidence is redacted in the SDK before persistence; every scan/finding/
   policy/notification transition writes an audit record; credentials stay
   in the AES-256-GCM secret store and are never echoed (masked in API
   responses and logs).
9. **Live integration tests for Semgrep/Trivy/Gitleaks** — new
   `packages/scanners/test/live.integration.test.ts` executes the REAL
   binaries through the production `runScan` path (committed git fixtures:
   eval() sink, vulnerable lodash lockfile, seeded AWS key), run inside the
   worker Docker image. Two production bugs found and fixed by these tests:
   Semgrep exits 0 on warning-severity findings (added `--error`), and
   Gitleaks false-cleans non-git directories (added `--no-git`).
10. **Email delivery reliability** — `EmailDeliveryError(retryable)` taxonomy:
    408/429/5xx and transport errors retry with bounded attempts + backoff;
    other 4xx are terminal; a 5-minute pending-delivery sweep re-enqueues
    stuck outbox entries.

## Part B — Native DefectDojo-like Security Workspace

Vulnerability management built directly into Pre-Mortem AI — the DefectDojo
deferral (B8) becomes an export-only option:

- **Products/applications + engagements** — tenant-scoped CRUD under
  `/api/v1/security/workspace/*` with `security:read`/`security:write`
  RBAC; engagements carry status, timeline and target metadata.
- **Tests and scan records** — workspace tests link engagements to
  security scans; findings reference their scan, repository, branch and
  commit.
- **Findings ingestion** — Semgrep (SARIF), Trivy (JSON), Gitleaks (JSON)
  and generic SARIF/JSON formats, normalized + redacted, idempotent per
  scan, capped at 10k findings.
- **Dedup + lifecycle** — unique `(tenantId, dedupKey)`; OPEN → CONFIRMED/
  FIXED/WONT_FIX/FALSE_POSITIVE; re-reported FIXED findings re-open; every
  transition pushes a capped history entry (50) with actor, timestamps and
  statuses (reopen/resolve audit trail).
- **Assignment/severity/remediation** — findings carry assignee, severity,
  status, remediation suggestion and due dates.
- **False-positive management** — FALSE_POSITIVE status with history; not
  silently dropped from metrics.
- **Risk acceptance** — `requestRiskAcceptance` → `decideRiskAcceptance`
  (approve/reject, no self-approval) with expiry; expired accepted risks
  re-open automatically on re-detection; direct PATCH into accepted-risk
  statuses is rejected (400).
- **Security policies + release gates** — per-tenant/per-project rules
  (MAX_FINDINGS, BLOCK_SECRET), server-side deterministic evaluation,
  fail-closed on missing evidence; DEPLOYMENT stages run the gate.
- **Dashboards/reports** — SCC overview + workspace report routes computing
  severity/status metrics from persisted findings (no fabricated data).
- **Notifications + audit** — outbox-backed security emails (critical
  findings, secrets, scan failures, gate blocks, overdue remediation,
  risk-acceptance expiry) and a full audit trail for workspace actions.

## Task C — test pass and acceptance recording

Executed, not estimated. See `docs/TEST_RESULTS.md` for the item-by-item
record. Highlights:

- Typecheck clean across all 6 workspaces.
- **465 unit tests / 44 files passing** (api 327, worker 59, web 16,
  shared 22, connectors 20, scanners 23).
- **14 live-MongoDB integration tests passing** (new
  `apps/api/src/tests/db/securityRepos.integration.test.ts`, run via the new
  `npm run test:integration` script against a dedicated test database).
- The integration suite **found and fixed two production bugs** that the
  in-memory fakes could not (see `TEST_RESULTS.md` Defects 10–11):
  `$set`/`$setOnInsert` path conflicts that broke every new-finding
  ingestion, and the async unique-index build race behind outbox dedup.
  The stabilization pass added a third (Defect 14): mixed-tenant
  `upsertMany` batches collapsed into one tenant.
- Item 12 (end-to-end scan on an authorized test repository) is now
  **EXECUTED** — the gap-9 live suite ran the real Semgrep/Trivy/Gitleaks
  binaries through the production `runScan` path inside the worker Docker
  image (results in `TEST_RESULTS.md`); two more production bugs surfaced
  and were fixed (Semgrep `--error`, Gitleaks `--no-git`).

## Task D — documentation

Updated: `DEVELOPMENT_STATUS.md`, `IMPLEMENTATION_PLAN.md`,
`TEST_RESULTS.md`, `REQUIREMENTS_TRACEABILITY.md`,
`ARCHITECTURE_DECISIONS.md` (ADR-020…025).
Created: `PHASE_2_STABILIZATION_REPORT.md`, this report,
`SECURITY_SCANNER_ARCHITECTURE.md`, `SECURITY_POLICY_GUIDE.md`,
`DEFECTDOJO_DEFERRAL.md`.

## Honest limitations (recorded, not hidden)

- Live scanner runs happen inside the worker Docker image (the gap-9 suite
  executed there); the bare development environment still has no binaries
  on PATH, so live scans on the host are not run.
- Security emails are outbox-ready but no SMTP/provider adapter is configured
  here; entries honestly stay PENDING/FAILED until one is wired.
- DefectDojo export remains deferred (documented); the native workspace
  removes the dependency for core workflows.
- PRE_MORTEM_ASSESSMENT stages remain publish-blocked until Phase 4.
- Real GitHub API calls remain covered by a stateful stub (Phase 2); the
  live suites use local git repositories for checkout semantics.
