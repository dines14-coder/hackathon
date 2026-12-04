# Pre-Mortem AI — Phase 2 Review and Phase 3 Qoder Prompt

**Date:** 4 December 2026  
**Purpose:** Save the review and the next-phase development prompt from this chat in a reusable Markdown file.

## Phase 2 Code Review Summary

The uploaded `premortem-ai` project includes GitHub and GitHub Actions connectors, an integration marketplace, React Flow pipeline builder, authenticated APIs, BullMQ workers, and execution history.

| Phase | Status |
|---|---|
| Phase 1 — Foundation & Security | Reported complete |
| Phase 1.1 — Security Hardening | Reported complete |
| Phase 2 — Integrations & Pipelines | Needs stabilization |
| Phase 3 — Security Command Center | Next phase |

The project's documentation reports **227 passing tests**. These were not independently rerun, and a real GitHub Actions deployment was not independently verified.

### Findings identified in the review

| Priority | Finding | Action |
|---|---|---|
| Critical | Pipeline stages are dispatched without reliably enforcing graph dependencies | Enforce dependency-based execution, approvals, conditions, and failure behavior |
| High | A verified webhook can be acknowledged even if queue submission fails | Introduce durable enqueue recovery |
| High | Webhook-triggered execution may repeat after partial processing failure | Add durable event-to-execution idempotency |
| High | CI cancellation may be recorded before provider confirmation | Track requested versus confirmed cancellation |
| High | `apps/api/.env` is present in the ZIP | Ensure it is excluded from distributable artifacts; rotate exposed real credentials, if any |
| Medium | GitHub integration is not verified against a real account | Conduct authorized live acceptance tests |

**Recommendation:** Stabilize Phase 2 before implementing Phase 3. These findings are based on code inspection, not necessarily reproduced runtime failures.

---

# COPY INTO QODER — PHASE 2 STABILIZATION + PHASE 3 SECURITY COMMAND CENTER

You are continuing development of my existing **Pre-Mortem AI** application.

**IMPORTANT: Do not rebuild the project from scratch. Do not remove or replace working functionality.**

First inspect the existing source code, actual database models, APIs, UI, worker processes, connector SDK, tests, and project documentation.

Use the existing architecture:

- Frontend: React, TypeScript, Vite, Tailwind, React Flow
- Backend: Node.js, Express, TypeScript
- Database: MongoDB
- Queues: Redis and BullMQ
- Integrations: GitHub and GitHub Actions
- Security: Existing authentication, RBAC, tenant isolation, audit logs and encrypted secret storage

Follow the existing implementation plan and master specification.

## TASK A — MANDATORY PHASE 2 STABILIZATION

Before implementing Phase 3, verify and resolve the following issues.

### A1. Correct pipeline execution behavior

Review `apps/api/src/services/executionService.ts` and the pipeline definition model.

The current execution logic appears to dispatch stages sequentially in code without enforcing pipeline graph dependencies.

Implement proper orchestration:

1. Respect node dependencies and directed edges from the visual pipeline builder.
2. Execute a stage only when its prerequisite stages have reached the required state.
3. Support configured conditions, retries and timeouts.
4. Prevent downstream stages from starting when prerequisite stages fail, unless explicitly configured.
5. Ensure unrelated parallel branches can execute independently where supported.
6. Persist stage and pipeline execution state transitions.
7. Ensure worker restarts do not duplicate external workflow dispatches.
8. Never mark a stage successful without corresponding evidence.
9. Preserve immutable published pipeline versions throughout execution.

Create tests covering sequential dependencies, parallel branches, failed prerequisites, retries, duplicate events and worker restarts.

### A2. Fix webhook reliability

Review:

- `apps/api/src/routes/webhooks.ts`
- `apps/worker/src/processors.ts`
- Webhook event persistence and queue handling

Requirements:

1. Verify webhook signatures before processing.
2. Prevent duplicate events using durable idempotency keys.
3. Ensure verified events are recoverable when BullMQ enqueueing fails.
4. Add a retry/recovery process for pending events.
5. Prevent the same webhook from launching duplicate executions after partial failure.
6. Confirm webhook tenant and integration ownership.
7. Add monitoring for failed, delayed and unprocessed webhook events.

### A3. Fix execution cancellation and reconciliation

1. Distinguish cancellation requested from cancellation confirmed by the external CI provider.
2. Do not mark a remote run cancelled unless the provider confirms the state.
3. Support delayed run discovery and bounded reconciliation.
4. Handle provider rate limits, network errors and timeouts.
5. Ensure terminal execution states remain accurate.
6. Test the complete execution lifecycle.

### A4. Security and integration verification

1. Verify no real credentials, JWT secrets, encryption keys or tokens are committed or bundled in distributable project archives.
2. Confirm `.env` files are excluded from Git and release artifacts.
3. Preserve production configuration fail-fast behavior.
4. Revalidate RBAC, tenant isolation, CSRF protection and WebSocket security.
5. Verify connector credentials remain encrypted and are never exposed through API responses or logs.
6. Validate GitHub and GitHub Actions using authorized test repositories when credentials are available.
7. If live credentials are unavailable, clearly label live validation as NOT TESTED.

Run all existing tests and fix any regressions.

**Do not proceed to Task B until critical Phase 2 issues have been resolved and regression tests pass.**

---

## TASK B — PHASE 3: SECURITY COMMAND CENTER

### B1. Security scanner connector architecture

Extend the existing connector SDK with real integration adapters for:

- **Semgrep** — SAST / source code vulnerabilities
- **Trivy** — dependency, filesystem, container image and IaC security scanning
- **Gitleaks** — secrets detection

Preserve support for future scanners.

Implement scanner capabilities, configuration validation, credential handling, availability checks, error classification, and execution status reporting.

Do not execute untrusted repository code or scanners inside the API server.

Use isolated, authorized CI runners or security scan workers.

### B2. Automated security scanning

Provide automated scans triggered by:

- New commits
- Pull requests
- Published pipeline stages
- Manual user requests
- Configurable scheduled scans

For each scan:

1. Resolve the authorized tenant, project, repository, branch and commit.
2. Determine the configured scanner and applicable policy.
3. Submit the scan to an authorized execution environment.
4. Track queued, running, completed, failed, cancelled and timed-out states.
5. Capture scanner exit status, timing and artifact references.
6. Persist results against the exact source commit.
7. Apply retry and concurrency controls.
8. Show accurate results in the frontend.

Implement actual scanner execution pathways. Do not use fabricated results.

### B3. Security findings ingestion and normalization

Support scanner output in supported JSON and SARIF formats.

Build a normalized findings model including:

- Finding ID and fingerprint
- Tenant and project
- Repository, branch and commit
- Scanner and rule ID
- Vulnerability type and category
- Severity and confidence
- File and line location
- Dependency or image reference where applicable
- Description and evidence
- Remediation guidance
- First seen / last seen
- Current status
- Assigned owner
- Scan and artifact references

Implement:

- Duplicate detection across repeated scans
- Existing versus newly discovered findings
- Resolved and reopened findings
- False-positive handling
- Accepted-risk exceptions with approver, reason and expiry
- Full audit history

Prevent source-code secrets and detected credentials from appearing in logs, alerts or unrestricted UI fields.

### B4. Security Command Center frontend

Build a functional enterprise security dashboard using the existing UI design system.

Include:

**Overview**

- Total open findings
- Critical, high, medium and low findings
- New findings
- Resolved findings
- Failed scans
- Findings by project
- Findings by scanner
- Findings by repository

**Vulnerability Management**

Create a searchable, filterable findings table.

Filters must include project, environment where applicable, scanner, severity, status, repository and date.

Each finding must have a working details page with evidence, history, assignment, remediation and audit events.

**Scan Management**

Provide scan history, manual scan requests, status, duration, failures and artifact references.

**Remediation Workflow**

Allow authorized users to assign findings, update status, document remediation and record approved exceptions.

All data must come from actual persisted scan results.

### B5. Pipeline security stages

Activate the existing pipeline stage types:

- SAST
- SCA
- SECRET_SCAN

Only activate a stage when its execution backend is genuinely implemented and tested.

Support:

1. Scanner selection per stage.
2. Project/repository configuration.
3. Execution against a specific commit.
4. Security policy thresholds.
5. Findings ingestion.
6. Stage result persistence.
7. Enforcement of pipeline graph dependencies.
8. Blocking downstream stages when configured security gates fail.
9. Authorized, audited exceptions.

Do not silently bypass failed scans or treat missing results as passing.

### B6. Security policies and release gates

Build configurable security policies for each tenant/project.

Example rules:

- Block a release when critical findings exceed the configured threshold.
- Block when a new hardcoded secret is detected.
- Require review for accepted-risk exceptions.
- Require successful completion of mandatory security scans.
- Treat unavailable scanners or missing evidence as INSUFFICIENT EVIDENCE, not PASS.

Ensure policies are deterministic and enforced server-side.

The AI system must never independently override a security policy or approve a deployment.

### B7. Security notifications

Implement real notifications for important security events, including:

- New critical findings
- Secret detection
- Failed mandatory security scans
- Security gate failures
- Overdue remediation
- Accepted-risk expiry

Support email through a configurable real delivery provider.

Persist notification attempts, delivery results and errors.

An event recorded in an outbox must not be presented as an email successfully delivered.

Do not expose secret contents in notifications.

### B8. Optional DefectDojo integration

Create an optional integration adapter for DefectDojo.

Requirements:

- Secure API credential storage
- Authorized project mapping
- Findings export/synchronization
- Idempotent synchronization
- Error and retry handling
- Audit history

Keep the native Pre-Mortem AI findings console fully functional without DefectDojo.

### B9. Security and operational controls

Implement:

- Tenant isolation across scans, findings and artifacts
- Project-level authorization
- Secure artifact storage/access
- Scanner concurrency limits
- Retry and dead-letter handling
- Ingestion size limits
- Input validation
- Safe parsing of untrusted scan results
- SSRF protections for external connections
- No arbitrary command execution from user-supplied scanner parameters
- Secret redaction
- Retention and cleanup rules
- Audit logging for all security operations

---

## TASK C — TESTING AND ACCEPTANCE

Run and record actual results for:

1. TypeScript typechecking across all workspaces.
2. All existing automated tests.
3. New scanner connector contract tests.
4. SARIF/JSON ingestion tests.
5. Duplicate findings and status transition tests.
6. Tenant and project isolation tests.
7. Security gate enforcement tests.
8. Scan queue retries and worker recovery tests.
9. Notification delivery and failure tests.
10. Frontend component tests.
11. Backend-to-database integration tests.
12. At least one end-to-end scan using an authorized test repository, if the execution environment supports it.

Where external services are unavailable, use controlled test doubles for automated tests and explicitly identify the unverified live scenarios.

Do not report tests as passed unless they were actually executed.

## TASK D — DOCUMENTATION

Update:

- `docs/DEVELOPMENT_STATUS.md`
- `docs/IMPLEMENTATION_PLAN.md`
- `docs/TEST_RESULTS.md`
- `docs/REQUIREMENTS_TRACEABILITY.md`
- `docs/ARCHITECTURE_DECISIONS.md`

Create:

- `docs/PHASE_2_STABILIZATION_REPORT.md`
- `docs/PHASE_3_IMPLEMENTATION_REPORT.md`
- `docs/SECURITY_SCANNER_ARCHITECTURE.md`
- `docs/SECURITY_POLICY_GUIDE.md`

Include setup instructions for Semgrep, Trivy, Gitleaks and optional DefectDojo.

## FINAL DELIVERY REQUIREMENTS

After implementation, provide:

1. Phase 2 defects identified and fixed.
2. Phase 3 features completed.
3. List of modified and newly created files.
4. Database and API changes.
5. Scanner integration configuration steps.
6. Test commands and actual test results.
7. Security findings and residual risks.
8. Known limitations and unverified integrations.
9. Features still unavailable.
10. Readiness assessment for Phase 4.

**FINAL RULES**

- Preserve the existing application and its functionality.
- Do not introduce fake scanner results or simulated production success.
- Do not hardcode security credentials.
- Do not silently disable security checks.
- Do not mark incomplete capabilities as completed.
- Do not move automatically into Phase 4.
- Do not claim production readiness without actual verification.

**Begin with Phase 2 stabilization, verify the fixes, and then implement Phase 3 Security Command Center in the existing project.**

---

## What Comes Next

When Phase 3 is successfully completed and validated, the next planned development phase is **Phase 4 — Pre-Mortem Risk Intelligence**, including deterministic risk scoring, evidence correlation, historical incident comparison, and the AI Security Gateway.

**Phase 3 acceptance principle:** A polished UI is not sufficient. The system must execute at least one real authorized security scan, persist findings, and enforce its configured security gate before Phase 3 can be called complete.
