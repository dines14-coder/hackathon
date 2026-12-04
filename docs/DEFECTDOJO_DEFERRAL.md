# DefectDojo Integration — Documented Deferral (B8)

**Status:** DEFERRED (approved 2026-12-04)
**Spec reference:** PRE-MORTEM AI Phase 3, section B8 ("Optional DefectDojo integration")

## Decision

The optional DefectDojo adapter is **deferred** rather than implemented. The
native Pre-Mortem AI Security Command Center (overview, findings, scans,
notifications) is fully functional without DefectDojo, which is what spec B8
requires as the baseline ("Keep the native Pre-Mortem AI findings console
fully functional without DefectDojo"). This is confirmed by the passing B2–B7
test suites (API, worker, shared, web).

## What B8 requires (for future reference)

- Secure API credential storage
- Authorized project mapping
- Findings export/synchronization
- Idempotent synchronization
- Error and retry handling
- Audit history

## Why deferred

1. **Explicitly optional.** The spec task list permits "optional adapter (or
   documented deferral)".
2. **No operator endpoint exists.** No DefectDojo deployment, URL, or
   credentials are available in this environment, so any adapter would be
   dead code that cannot be exercised end-to-end. Shipping an untestable
   integration would violate the spec's final rule: no production-readiness
   claims without verification.
3. **The integration surface is cleanly separable.** DefectDojo is an
   *exporter* — it consumes findings already stored in the native console and
   touches none of the B1–B7 paths.

## How to implement later (using existing primitives)

The codebase already contains every primitive the adapter needs; none require
modifying existing services:

1. **Secure credential storage** — store the DefectDojo API token in the
   existing encrypted tenant `SecretStore` (`secretStore.upsert(tenantId,
   "integration", "defectdojo-api-token", …)`), the same mechanism used for
   SCM credentials.
2. **Authorized project mapping** — extend `IntegrationRecord` (a
   `connectorId: "defectdojo"` entry) with a project-mapping config, or add a
   small `securityDefectDojoMappings` collection; authorization follows the
   existing tenant + project membership model.
3. **Findings export/synchronization** — a new
   `DefectDojoSyncService` + `defectdojo-sync` queue + worker processor
   mirroring the `notification-delivery` outbox pattern: records are exported
   in batches with per-finding idempotency keys, retried with bounded
   attempts, and every result persisted.
4. **SSRF-safe transport** — reuse `createGuardedHttpClient` with an
   allowlist containing only the configured DefectDojo hostname (the same
   pattern used by `HttpEmailProvider`).
5. **Error/retry + audit** — reuse `EnqueueJob` retry semantics and
   `AuditService` actions (e.g., `security.defectdojo.exported` /
   `security.defectdojo.failed`).

## Acceptance note

- The native Security Command Center remains the single findings console and
  passes all automated tests without any DefectDojo configuration.
- Re-opening this item is a standalone, additive task: no existing schema,
  service, or route changes are required.
