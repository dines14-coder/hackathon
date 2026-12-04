# Integration Security — Phase 2

Security controls applied to the Integration Marketplace, connectors, webhooks, pipelines and executions. Cross-reference: [PHASE_1_1_SECURITY_REVIEW.md](./PHASE_1_1_SECURITY_REVIEW.md) (application-wide hardening).

## Threat model (Phase 2 additions)

| Threat | Control |
| --- | --- |
| SSRF through connector URLs / repo names | Guarded HTTP client: HTTPS-only, hostname allowlist, redirect refusal, bounded timeouts |
| Credential theft from DB dumps or backups | AES-256-GCM encryption of all integration credentials (`EncryptedSecretStore`) |
| Credential leakage via API responses | Credential fields are masked (`••••••••`) on every read path; raw values never serialized |
| Credential leakage via logs | Pino redaction includes secret keys; connector audit events log metadata only |
| Forged webhooks | HMAC-SHA256 signature verification (`X-Hub-Signature-256`), constant-time comparison; unsigned/unverifiable payloads → 400 |
| Webhook replay / duplicate processing | Delivery-id dedup persisted per (integration, deliveryId); worker short-circuits already-PROCESSED events |
| Cross-tenant data access | Every repo/service call takes `tenantId` from the verified session; foreign ids → 404 (no existence leak); negative tests cover integrations, pipelines, executions |
| Privilege escalation via pipelines | `pipeline:write` gates create/publish/trigger/sync/cancel; `pipeline:read` gates lists/detail; marketplace write under `integration:write` |
| Arbitrary code execution on the server | No shell runner exists. Stages only dispatch to external CI providers; unsupported stage types are publish-blocked (`stage_unavailable`) |
| Fabricated results | Status model forces honest states; unknown provider states → UNKNOWN; sync-window exhaustion → UNKNOWN with explanation |
| Config injection from stage `config` | `config` is a validated record of strings/known keys; SSRF guard still applies because providers resolve through the guarded client |
| Provider token exfiltration by a connector | Connectors receive secrets only through `ConnectorRuntime`, have no storage access, and are unit-tested to never log secrets |
| Queue poisoning | Job payloads are validated in processors (missing/invalid fields throw before any provider call); jobs are tenant-scoped and logged with correlation ids |

## Secret lifecycle

1. **Write**: `POST /integrations` accepts `credentials` → `EncryptedSecretStore.set` (AES-256-GCM, random 12-byte IV per value, auth tag) → persisted in the `secrets` collection as `{ciphertext, iv, authTag}`. Key = `SECRET_ENCRYPTION_KEY` (64 hex chars; production refuses the dev default key — see Phase 1.1 config fail-fast).
2. **Read**: never returned. API responses contain `credentials: { token: "••••••••" }` masked placeholders.
3. **Use**: `IntegrationService.loadInstance` decrypts on demand, builds the connector runtime, and hands it to connector code for the duration of one call. Decrypted values are never persisted, logged, or serialized.
4. **Rotate**: `PATCH /integrations` replaces the credential record (new ciphertext); old ciphertext is not recoverable without the key.
5. **Delete**: `DELETE /integrations` removes the integration record and its secrets.

Tests: `apps/api/src/tests/security/secretStore.test.ts` (round-trip, tamper detection, cross-key isolation), `apps/api/src/tests/routes/integrations.routes.test.ts` (masked reads, no raw leakage).

## SSRF guard detail

`packages/connectors/src/http.ts` — every outbound connector request goes through `createGuardedHttpClient`:

- Protocol: HTTPS only; HTTP permitted exclusively toward loopback and only when `allowLocalhost` is explicitly enabled (default: non-production — used by mock servers in dev/tests).
- Host allowlist checked against the **literal hostname** before any connection is made (mitigates DNS-rebinding; the resolved IP is never consulted for authorization).
- `redirect: "error"` — provider redirects are refused, blocking redirect-based SSRF and open-redirect abuse.
- `AbortSignal.timeout` bounds every request; timeouts surface as retryable `TIMEOUT`.
- Violations raise `CONFIG_INVALID` before any socket is opened.

Tests: `packages/connectors/src/http.test.ts` — non-HTTPS refusal, non-allowlisted-host refusal with zero fetch calls, malformed-URL refusal, metadata-URL (169.254.169.254) refusal, redirect policy assertion, timeout mapping.

## Webhook ingestion

`apps/api/src/routes/webhooks.ts`:

1. `express.raw({ type: "application/json" })` — the body is consumed before JSON/body parsers so signature verification covers the exact bytes GitHub signed.
2. Header presence + HMAC-SHA256 verification (`verifyWebhook` on the connector definition; `timingSafeEqual` for comparison).
3. Delivery-id dedup: an existing event with the same `(integrationId, deliveryId)` returns 200 without re-processing.
4. Persist `WebhookEventRecord` with extracted metadata `{repo, branch, commitSha}`; enqueue `scm-processing` fire-and-forget (webhook ack does not depend on pipeline execution).
5. Worker: VERIFIED → auto-trigger → PROCESSED; idempotent; terminal failures mark FAILED and never crash the worker.

Tests: `apps/api/src/tests/routes/webhooks.routes.test.ts` (6) + `apps/worker/src/processors.test.ts` (11).

## Permission model (Phase 2 additions)

Permissions added to the shared matrix: `integration:read`, `integration:write`, `pipeline:read`, `pipeline:write`. Enforcement is server-side on every route via the `requirePermission` middleware (audited); the UI only uses permissions to hide controls.

## Execution honesty rules

1. Only PUBLISHED pipelines execute (409 otherwise).
2. Every stage status is derived from a real provider response or a real local failure; there is no "assume success" path.
3. Unknown provider states map to UNKNOWN; sync is bounded (120 polls) and exhaustion produces UNKNOWN + explanation.
4. Cancel failures produce UNKNOWN with the real error — never a fabricated CANCELLED.
5. Execution records persist real external refs (provider run URLs) for deep-linking; URLs open in new tabs with `rel="noreferrer"`.
6. Tenant isolation applies to executions exactly as to other resources (404 on foreign ids); negative tests included.

## Residual risks (accepted, documented)

- **Credential master key in env** — single master key, no KMS rotation yet (known limitation since Phase 1; Phase 8).
- **In-memory rate limiting** — per-instance (ADR-012); webhook endpoint additionally protected by signature verification + dedup rather than rate alone.
- **GitHub-only connectors** — the marketplace catalog is extensible, but only GitHub SCM/CI exist; other providers arrive in later phases.
- **Webhook secrets** — GitHub webhook verification uses the integration's configured webhook secret; a weak user-chosen secret weakens HMAC (documented in the marketplace UI help text).
