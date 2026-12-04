# Phase 1.1 — Security Hardening Review & Verification Report

Status: **COMPLETE — all critical and high findings resolved, acceptance criteria met.**
Date: 2026-12-04. Scope: existing Phase 1 application (no rebuild, no removed functionality).

---

## 1. Method

1. **Source inspection** of every security-critical path: config bootstrap, admin
   registration, token issuance/refresh, session lifecycle, middleware
   (authenticate/authorize), WebSocket handshake, secret store/crypto, logging,
   error handling, and container/compose infrastructure.
2. **Independent test execution** — documented results were not trusted; every
   suite was re-run locally (`npm test`, `npm run typecheck`, web `vite build`,
   `docker compose config`, and the live verification script against the real
   stack).
3. **Remediation** with regression tests for every fix, then re-execution of the
   full matrix.

**Baseline (before Phase 1.1):** 96 tests passing across 4 workspaces (matches
the documented state — the prior test results were accurate). API: 66 tests in 6 files.

**After hardening:** 139 tests passing. API: 109 tests in 11 files
(+43 security tests, +5 new suites). Web build, typechecks, compose validation
and 15/15 live checks all green.

---

## 2. Findings and resolutions

| ID | Severity | Finding | Resolution | Verification |
| --- | --- | --- | --- | --- |
| C1 | Critical | Production could start with dev defaults: `DEV_JWT_SECRET`, all-zero encryption key, `COOKIE_SECURE=false`, wildcard CORS, unrestricted first-user registration | `config.ts` `assertProductionSafe()` fails startup on: dev JWT secret / <32 chars, zero master key, insecure cookies, dev/wildcard CORS origins, missing admin bootstrap material, short admin password, `ALLOW_FIRST_USER_REGISTRATION=true`. Errors name variables only — never values. | `productionConfig.test.ts` (13 tests) |
| C2 | Critical | Unrestricted first-user registration: anyone hitting a fresh prod instance became SUPER_ADMIN; concurrent registrations could race | One-time bootstrap: prod requires `BOOTSTRAP_TOKEN` (min 16 chars, constant-time `safeEqual` via `X-Bootstrap-Token` header); the "already installed" state is an atomic `SystemState` unique-key claim (create-or-fail), so concurrent bootstrap attempts resolve to exactly one winner and the claim is released on failure. Dev keeps the explicit `ALLOW_FIRST_USER_REGISTRATION=true` workflow. | `bootstrapGate.test.ts` (prod 403 without token, header passes, concurrency `Promise.allSettled` → exactly 1 success, claim release on failure, Secure cookie set) |
| C3 | Critical | Access token stored in `localStorage` (exfiltrated by any XSS); session restore depended on it | `apps/web/src/lib/api.ts` rewritten: access token lives only in module memory; CSRF token in `sessionStorage` (per-tab, enables reload restore); session restore = silent refresh + `/me`; cross-tab sign-out via `BroadcastChannel("pmrt.session")`; `refreshSession()` clears all token state on failure; `hasPersistedSession()` gates the boot restore. No `localStorage` token usage remains. | `apps/web/src/tests/api.test.ts` (5 tests); grep audit for localStorage/sessionStorage token reads |
| C4 | Critical | MongoDB + Redis exposed on `0.0.0.0` with no auth; no prod deployment file | Dev compose: DBs bound to `127.0.0.1`, internal bridge network, `security_opt: no-new-privileges`. New `docker-compose.prod.yml`: no DB host ports, Mongo root auth + least-privilege `premortem` app user (`infrastructure/docker/mongo-init.js`), Redis `--requirepass`, `${VAR:?}` fail-fast required secrets, `read_only: true` + tmpfs, non-root images. | `docker compose config` — dev: exit 0; prod without secrets: exit 1 listing every missing required variable; prod with secrets: exit 0 |
| C5 | Critical | Revoked sessions kept working until JWT expiry; refresh rotation did not revoke the old session | `authenticate.ts` performs a per-request session-liveness check (`revokedAt`/`expiresAt`). `authService.refresh()` now revokes the replaced session on rotation; reuse detection (`replacedById`) is checked **before** `revokedAt` so replays of rotated tokens still trigger family-wide revocation. | `sessionSecurity.test.ts` (revoked → 401, expired → 401, rotation revokes previous session, logout revokes), `authService.test.ts` reuse test; live check: rotated-out access token rejected with 401 |
| C6 | Critical | WebSocket handshake trusted the JWT only — suspended users, revoked sessions and dropped memberships kept a socket alive | `socket/platform.ts` `createSocketAuth()` mirrors HTTP checks: token verify → membership → user status (≠ SUSPENDED) → session liveness; tenant/user pinned to `socket.data`. | `socketAuth.test.ts` (8 tests: valid, missing, malformed, foreign-secret, suspended, revoked, no-membership, unknown sid) |
| H1 | High | Logs could leak secrets — pino `redact` paths used `*.field`, which does not match top-level keys | `logger.ts` redacts top-level AND nested sensitive paths: authorization/cookie/bootstrap headers, password, passwordHash, accessToken, refreshToken, csrfToken, token, tokenHash, secret, ciphertext, authTag, iv, masterKeyHex. | `loggerRedaction.test.ts` (4 tests, injected capture stream) |
| H2 | High | API/worker containers ran as root | `Dockerfile.api`, `Dockerfile.worker` add `USER node`; web moves to `nginxinc/nginx-unprivileged:1.27-alpine` (listen 8080, EXPOSE 8080). | Compose validation + image base inspection |
| H3 | High | Malformed JSON / oversized bodies surfaced as 500 with no distinct handling | `errors.ts` maps `entity.parse.failed` → 400 `BAD_REQUEST`, `entity.too.large` → 413 `PAYLOAD_TOO_LARGE`. | `sessionSecurity.test.ts` malformed-JSON test |
| L1 | Medium | No route-level proof that VIEWER cannot write environments | Added POST/PATCH/DELETE `environments` denial assertions (403, `FORBIDDEN`, audited) to the routes suite VIEWER test. | `api.routes.test.ts` |

Cross-tenant isolation was already sound (tenant-scoped lookups via `findByTenantAndId`,
404s not 403s) and is now regression-locked by the routes suite plus the new
security suites.

---

## 3. Hardening summary by requirement (§ 2.1–2.7)

### 2.1 Production config security
`assertProductionSafe()` runs at boot in production and throws on any insecure
default. Secrets are validated for strength (`JWT_SECRET` ≥ 32 chars,
`SECRET_ENCRYPTION_KEY` = 64 hex chars, `BOOTSTRAP_TOKEN` ≥ 16 chars,
`ADMIN_PASSWORD` ≥ 12 chars). `COOKIE_SECURE` must be enabled; CORS must be an
explicit HTTPS allowlist; error messages contain variable names only.

### 2.2 Secure admin bootstrap
First-user registration is closed by default (`ALLOW_FIRST_USER_REGISTRATION`
defaults to `false`). Production bootstrap requires the `X-Bootstrap-Token`
header; installation state is claimed atomically via a unique `SystemState`
record (create-or-fail), making duplicate/concurrent registration a 403 for all
but one caller. The claim is released if the transaction fails, so a failed
bootstrap does not brick the instance. Dev-only workflow is preserved behind the
explicit opt-in flag and the Register UI accepts an optional bootstrap token.

### 2.3 Secure token management
Access token: module-memory only in the web client — never `localStorage`,
never `sessionStorage`. Refresh token: opaque, SHA-256-hashed at rest,
httpOnly `pmrt` cookie (path `/api/v1/auth`, SameSite=Lax, Secure per config),
rotated on every refresh with the old session revoked immediately. Reuse of a
rotated token revokes the whole family. CSRF: double-submit `X-CSRF-Token`
required on cookie-based endpoints. Session restore after reload via silent
refresh; cross-tab sign-out via BroadcastChannel; logout clears both token
states. Every authenticated request re-validates the session against the DB.

### 2.4 Authorization / tenant isolation
Verified and regression-tested: cross-tenant IDs resolve to 404 (no existence
leak); project membership is enforced by the authorize middleware
(`projectAccess`); suspended users, revoked and expired sessions are rejected on
every HTTP route **and** on WebSocket handshakes; denials are written to the
tenant audit log (`authorization.denied`). Negative coverage now includes
VIEWER denials for projects, users, audit **and** environment writes.

### 2.5 Infrastructure
Development: DBs bound to `127.0.0.1`, services on an internal bridge network,
no-new-privileges on all containers. Production (`docker-compose.prod.yml`):
Mongo/Redis internal-only with authentication (root + least-privilege app user),
required-secret interpolation that fails startup when absent, read-only root
filesystems with tmpfs scratch, non-root images, health checks for both DBs,
persistent volumes, and no credentials in the file itself. `.env.example`
documents every variable and generation commands; `.gitignore` excludes all
`.env*` files.

### 2.6 Secrets handling
AES-256-GCM with fresh random IV per encryption; key length validated (32 bytes)
at crypto boundary; tampered ciphertext/auth tags rejected (decrypt throws,
store returns `null`); version bumps on re-set; `list()` returns metadata only.
API responses never contain stored secrets; audit entries store actions not
values; pino redaction covers top-level and nested sensitive paths.
Key versioning is per-secret (`version` field); a KMS/Vault swap is supported by
the `SecretStore` interface without touching callers.

### 2.7 Automated security tests
Five new suites (43 tests) cover: production config fail-fast, bootstrap gating
and concurrency, session liveness/revocation/expiry/suspension/rate limiting/
malformed input, WebSocket authentication negatives, and log redaction — plus
route-level authorization negatives and the existing crypto/secret-store suites.

---

## 4. Verification evidence

| Check | Result |
| --- | --- |
| `npm test` (all workspaces) | **139/139 passed** — api 109 (11 files), web 9, worker 6, shared 15 |
| `npm run typecheck` (api, web, worker, shared) | clean |
| `npm run build --workspace @premortem/web` | built (104 modules, no errors) |
| `docker compose config` (dev) | exit 0 |
| `docker compose config` (prod, no secrets) | exit 1 — fails listing every missing required variable (fail-fast verified) |
| `docker compose config` (prod, with secrets) | exit 0 |
| Live stack `scripts/verify-live.ps1` | **15/15 PASSED** — incl. rotated-token rejection (401), self-registration gate (403), tenant-scoped 404s |

The live stack runs the hardened code against the existing database — no schema
changes, no data loss, and all Phase 1 features still pass end-to-end.

---

## 5. Remaining noncritical limitations (accepted, documented)

1. **Development databases remain authless** — by deliberate design. The live
   dev volume predates init scripts and Mongo only runs `docker-entrypoint-initdb.d`
   on first boot; enabling auth would force a volume wipe. Mitigation: dev
   compose binds 27017/6379 to `127.0.0.1` only, on an internal bridge network.
   Production requires auth (see §2.5).
2. **Login rate limiter is in-memory** (per ADR-012) — a restarted or
   horizontally-scaled API resets failure counters and the limiter is not shared
   across replicas. Acceptable for Phase 1.1; a Redis-backed limiter is the
   Phase 2+ path.
3. **Session liveness costs one DB read per authenticated request.** This is the
   chosen revocation trade-off (immediate enforcement vs. pure JWT statelessness)
   and is consistent with the security requirements; it can be replaced by a
   Redis session cache later without API changes.
4. **TLS termination is expected at the edge** (load balancer / reverse proxy)
   in the prod compose; `COOKIE_SECURE=true` is enforced regardless, and the
   nginx service publishes :80 for the edge to front.
5. **Bootstrap token rotation** (changing `BOOTSTRAP_TOKEN` post-install) is an
   env-var operation only; the installation claim itself is permanent until an
   operator resets it.

None of these are critical; none block Phase 2. They are re-visited in the
Phase 2 integration-security work (webhook signing, connector secret scoping).
