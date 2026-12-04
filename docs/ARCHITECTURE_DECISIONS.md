# Architecture Decisions

Record of technical decisions made during implementation. Each entry follows the four-tuple form: Conclusion / Rationale & trade-offs / Rejected alternatives / Applicability & expiry.

## ADR-001: npm workspaces for the monorepo

- **Conclusion**: TypeScript monorepo managed with npm workspaces (`apps/*`, `packages/*`). Shared code is consumed directly from TypeScript source.
- **Rationale & trade-offs**: Zero additional tooling beyond npm; workspaces symlink packages so `apps/api`, `apps/web`, `apps/worker` import `@premortem/shared` without a build step. Slightly slower cold installs than pnpm; acceptable for this project size.
- **Rejected alternatives**: pnpm (faster, but requires an extra tool install on every developer machine), Turborepo (build orchestration overkill for Phase 1), Yarn classic (unmaintained).
- **Applicability & expiry**: Entire project lifetime. Revisit if package count or install times become painful.

## ADR-002: tsx/vite/vitest run TypeScript directly — no per-package build step

- **Conclusion**: The API and worker run via `tsx`; the web is bundled by Vite; tests run via Vitest. `packages/shared` ships TS source (`"main": "src/index.ts"`).
- **Rationale & trade-offs**: Removes a whole class of build-ordering bugs in monorepos; typecheck remains available (`npm run typecheck`) as a CI gate. Production Docker images run `tsx` — a dev-dependency-style runtime, but startup JIT cost is negligible for this stage.
- **Rejected alternatives**: `tsc --build` with project references (correct but slow and brittle), pre-bundling shared (needs watch tooling).
- **Applicability & expiry**: Until performance demands precompiled output; expected to be revisited in Phase 8 hardening.

## ADR-003: MongoDB + Mongoose for metadata, Redis + BullMQ for async work

- **Conclusion**: MongoDB is the system of record for tenants, users, sessions, projects, environments, security findings, pipelines, incidents, and AI policy decisions. Redis backs BullMQ queues and short-lived rate-limiting.
- **Rationale & trade-offs**: Matches the specification; flexible schema suits heterogeneous evidence records; compound indexes + Zod validation at the API boundary compensate for the lack of schema enforcement.
- **Rejected alternatives**: PostgreSQL (excellent, but spec mandates MongoDB-first with external specialized stores for metrics/logs/traces).
- **Applicability & expiry**: Entire project lifetime. High-volume telemetry is explicitly NOT stored in MongoDB (see ADR-007).

## ADR-004: Bearer access token + rotated httpOnly refresh cookie

- **Conclusion**: Access tokens are short-lived (15 min) JWTs held in browser memory and sent as `Authorization: Bearer`. Refresh tokens are opaque 256-bit random values, stored SHA-256-hashed in the `sessions` collection, delivered in a `SameSite=Lax`, `httpOnly` cookie scoped to `/api/v1/auth`, and rotated on every use. Reuse of a replaced token revokes the whole token family.
- **Rationale & trade-offs**: Memory-held access tokens eliminate CSRF surface for state-changing API calls while keeping XSS blast radius small; cookie refresh allows silent re-authentication. Two token types are more code than one, but this is the standard hardened pattern.
- **Rejected alternatives**: Cookie-only JWT (CSRF risk on state-changing endpoints), localStorage tokens (XSS theft), refresh-in-body (exposes token to JS/logging).
- **Applicability & expiry**: Entire project lifetime.

## ADR-005: CSRF defense-in-depth on cookie-authenticated endpoints

- **Conclusion**: The three cookie-authenticated endpoints (`/auth/refresh`, `/auth/logout`, `/auth/change-password`) additionally require an `X-CSRF-Token` header equal to a token issued at login/refresh and stored hashed on the session record.
- **Rationale & trade-offs**: `SameSite=Lax` already blocks cross-site POST in modern browsers; the header is a second, cheap layer and guards older clients. Slight complexity in client plumbing.
- **Rejected alternatives**: Synchronizer token pattern with server-side state lookup per request (same result, more lookups); no CSRF defense (unacceptable per spec §8).
- **Applicability & expiry**: Until browsers universally enforce SameSite strictness.

## ADR-006: AES-256-GCM encrypted secret store with pluggable backend

- **Conclusion**: Integration credentials are never stored in plaintext. `SecretStore` encrypts values with AES-256-GCM using a master key from `SECRET_ENCRYPTION_KEY` (64 hex chars) and persists ciphertext+IV+authTag in the `secrets` collection. The interface (`get/set/delete/list`) isolates callers; a Vault-style backend can be added later behind the same interface.
- **Rationale & trade-offs**: Meets "secure integration credentials" (spec §3.13) with zero extra infrastructure. Key management (rotation, KMS) is deferred and documented as a known limitation.
- **Rejected alternatives**: Plaintext fields (violates spec), mandatory HashiCorp Vault in Phase 1 (infrastructure burden before any connector exists).
- **Applicability & expiry**: Phase 1–3. Revisit for KMS/Vault in Phase 8.

## ADR-007: Evidence separation — metadata in Mongo, bulk telemetry elsewhere

- **Conclusion**: Only management metadata and aggregated results live in MongoDB. Raw logs, traces, metrics, and large scanner/artifact payloads belong to specialized stores (OpenTelemetry collectors, object storage) connected through adapter interfaces.
- **Rationale & trade-offs**: Prevents unbounded collection growth and meets spec §26. Requires disciplined schema design (evidence references point at external stores).
- **Rejected alternatives**: Everything in MongoDB (operationally hazardous).
- **Applicability & expiry**: Entire project lifetime.

## ADR-008: Tenant isolation is server-side, scope-first

- **Conclusion**: Every authenticated request carries `orgId` derived from the verified session (never from client input). Repositories and services take `tenantId` as a mandatory first-class argument; document queries never rely on client-supplied IDs alone. Cross-tenant access returns 404 (not 403) to avoid existence leaks.
- **Rationale & trade-offs**: The strongest practical guarantee against cross-tenant leakage; enforced in tests (tenant isolation suite).
- **Rejected alternatives**: Client-scoped filtering (security hole), middleware-only enforcement (bypassed by new endpoints that forget the filter).
- **Applicability & expiry**: Entire project lifetime.

## ADR-009: RBAC via role→permission matrix, shared between API and UI

- **Conclusion**: Roles (Super Admin … Viewer) map to fine-grained permissions (`project:read`, `deployment:execute`, …) in `packages/shared`. The API enforces permissions server-side; the UI uses the same map only to hide controls. Project-level membership grants additive project-scoped permissions.
- **Rationale & trade-offs**: One source of truth for what each role can do; easy to audit; additive membership avoids role explosion.
- **Rejected alternatives**: Hardcoded role checks per endpoint (fragile), ACL tables (overkill for Phase 1).
- **Applicability & expiry**: Entire project lifetime; revisit if customers demand fully custom roles.

## ADR-010: Data classification policy is schema + defaults now, enforcement in Phase 4

- **Conclusion**: The four-level classification model (Public / Internal / Confidential / Restricted) ships in Phase 1 as a persisted, admin-editable policy per tenant with documented defaults (Restricted → no raw AI transfer; Confidential → private AI by default). The AI Security Gateway in Phase 4 consumes this policy as its single source of truth.
- **Rationale & trade-offs**: Spec §9 requires the model to exist before any AI traffic; shipping it early avoids retrofitting schemas.
- **Rejected alternatives**: Hardcoded constants in gateway code (not admin-configurable, violates spec).
- **Applicability & expiry**: Permanent; defaults may change with compliance review.

## ADR-011: bcryptjs for password hashing

- **Conclusion**: Passwords are hashed with bcrypt (cost 12) via `bcryptjs`, a pure-JS implementation.
- **Rationale & trade-offs**: No native build step (reliable on Windows/CI); adequate for Phase 1. Slower than native `bcrypt`/`argon2` under load.
- **Rejected alternatives**: `bcrypt` (native build issues), `argon2` (native build issues), scrypt (less common review surface).
- **Applicability & expiry**: Revisit in Phase 8 hardening (prefer argon2id with native bindings).

## ADR-012: In-process rate limiting for Phase 1

- **Conclusion**: Login and API rate limits use `express-rate-limit` with the default in-memory store; login lockout uses the persisted `loginAttempts` collection (5 failures → 15 min lock).
- **Rationale & trade-offs**: Zero Redis coupling at startup; lockout persistence survives restarts. In-memory limits are per-instance — acceptable with a single API replica; a Redis store is the documented upgrade path.
- **Rejected alternatives**: Redis-backed limiting from day one (adds coupling before multi-instance is real).
- **Applicability & expiry**: Phase 1; switch to Redis store when the API scales beyond one instance (Phase 8).

## ADR-013: No fabrication — unavailable modules are labeled, not faked

- **Conclusion**: UI modules not yet implemented (pipelines, security console, monitoring, copilot, …) render as clearly labeled "unavailable in this phase" panels. No placeholder charts, mock integrations, or synthetic data anywhere.
- **Rationale & trade-offs**: Spec §6 mandates this; honest states build user trust and keep the backlog honest.
- **Rejected alternatives**: Static demo data (violates "No fabricated operational data").
- **Applicability & expiry**: Permanent project rule.

## ADR-014: Connector SDK as its own workspace with dependency-injected runtime

- **Conclusion**: Provider code lives in `packages/connectors` (`@premortem/connectors`), shared by the API and the worker. A connector receives everything through `ConnectorRuntime` (tenantId, integration id, config, decrypted secrets, guarded HTTP client, audit callback) and has no database or Express imports.
- **Rationale & trade-offs**: The worker needed provider code for webhook processing and run sync; keeping it in `apps/api` would have coupled the worker to the API app. Runtime injection also makes connector unit tests trivial (inject `fetchImpl`). Cost: a fifth workspace with explicit exports.
- **Rejected alternatives**: Re-implementing providers in the worker (drift), a shared “lib” folder without a package boundary (uncontrolled imports).
- **Applicability & expiry**: Entire project lifetime; every future provider lands here.

## ADR-015: External-CI-only pipeline execution — no shell runner, ever

- **Conclusion**: Pipelines never execute user code inside the application. Each stage either dispatches to a connected external provider (SCM verify, CI workflow dispatch) or is platform-internal (NOTIFICATION → status events). Unavailable stage types cannot be published (`stage_unavailable`).
- **Rationale & trade-offs**: Spec Task 4 explicitly forbids “an unrestricted shell runner inside the application server”. This also caps the blast radius of compromised connectors. Trade-off: less power than self-hosted runners; mitigated by honest UNKNOWN statuses for stages without a backend.
- **Rejected alternatives**: Sandboxed shell executors (violates the spec), full in-app runner queue (attack surface).
- **Applicability & expiry**: Permanent. DEPLOYMENT stages dispatch on the CI connector until native CD connectors land in Phase 5.

## ADR-016: Honest execution status — UNKNOWN is a first-class terminal state

- **Conclusion**: Execution/CI status uses one uniform enum (PENDING/RUNNING/SUCCEEDED/FAILED/CANCELLED/UNKNOWN). Provider states map through an explicit table; unmappable states and sync-window exhaustion (120 polls ≈ 1 h) become UNKNOWN with an explanatory error — never SUCCEEDED/FAILED by inference. GitHub `workflow_dispatch` returns 204 without a run id, so runs are discovered by polling `listRuns` and matching workflow id + dispatch time.
- **Rationale & trade-offs**: “Do not fabricate execution results” (spec §6/§12). UNKNOWN keeps the UI truthful and audit-able. Cost: slightly more polling and a documented sync window.
- **Rejected alternatives**: Mapping unknown to FAILED (false negatives), unbounded polling (resource waste), fabricating run ids (integrity violation).
- **Applicability & expiry**: Entire project lifetime; MAX_SYNC_POLLS may become configurable in Phase 8.

## ADR-017: Worker shares domain services via `@premortem/api/worker-support`

- **Conclusion**: The worker imports `buildWorkerSupport` from the API package to construct the same Mongo repositories, encrypted secret store, audit sink and `ExecutionService` the API uses, then registers BullMQ processors on top.
- **Rationale & trade-offs**: One implementation of state transitions and secret handling — worker-side sync cannot diverge from API-side sync. Trade-off: the worker package depends on the API package (a somewhat unusual direction), accepted for a monorepo where the API is the domain home.
- **Rejected alternatives**: Duplicating services in the worker (drift), extracting every domain service into a third package (churn without benefit at this size).
- **Applicability & expiry**: Until the domain grows large enough to warrant a dedicated `packages/domain`; revisit in Phase 6.

## ADR-018: Stage provider = connector id, resolved to the tenant's enabled integration at execution time

- **Conclusion**: `stage.provider` stores the connector id (e.g. `github-ci`) — the same key publish validation uses. At execution, `ExecutionService.loadProvider` lists the tenant's integrations and resolves the first enabled record with that connector id.
- **Rationale & trade-offs**: Publish validation must work against connector definitions (category checks) while execution needs a concrete integration instance (with secrets). Keying stages by connector id keeps the definition stable when integrations are re-created; resolution failures yield honest 404/FAILED states.
- **Rejected alternatives**: Storing integration record ids in stage definitions (breaks on credential rotation/re-creation; leaks internal ids), per-stage credential references (complexity).
- **Applicability & expiry**: Entire project lifetime; revisit if one tenant needs multiple same-kind providers per stage.

## ADR-019: BullMQ worker connections use `maxRetriesPerRequest: null`

- **Conclusion**: The ioredis client shared by BullMQ Workers must set `maxRetriesPerRequest: null`; otherwise BullMQ rejects the connection at Worker construction ("Your redis options maxRetriesPerRequest must be null") because blocking commands must not be interrupted by retry limits.
- **Rationale & trade-offs**: This is a BullMQ requirement, not a preference; `null` lets ioredis keep blocking commands alive across transient Redis hiccups, which is exactly what a worker wants. Producers (Queue.add) work with either setting.
- **Rejected alternatives**: `maxRetriesPerRequest: 1` (worker boot failure, observed live during Phase 2 verification), separate producer/consumer clients (unnecessary complexity at this scale).
- **Applicability & expiry**: Until BullMQ changes its requirement; apply to any future worker connection.

## ADR-020: Scanner SDK as its own workspace with a hardened subprocess runner

- **Conclusion**: Scanner adapters (Semgrep/Trivy/Gitleaks) live in `packages/scanners` (`@premortem/scanners`) and execute scanner CLIs as child processes through a hardened runner: `shell: false` (no shell interpolation), environment whitelist, bounded stdout/stderr (16 MiB default), configurable timeout (15 min default) with SIGTERM → SIGKILL escalation, and exit-code mapping to scan outcomes. Adapters normalize raw output (JSON/SARIF) into a common finding shape and redact secret evidence before it ever leaves the package.
- **Rationale & trade-offs**: Scanning happens on the worker, not the API; a dedicated package mirrors the `packages/connectors` pattern (ADR-014). The runner is the security boundary around untrusted CLI output — no shell, no inherited environment, no network grants, hard caps on output and time. Trade-off: we run vendor CLIs as processes instead of libraries, which ties us to their exit-code/output contracts (covered by contract tests).
- **Rejected alternatives**: In-process scanner libraries (version-lag and native-build pain; gitleaks has no stable library), remote SaaS scan APIs (requires external service + network egress before Phase 8), shell-based `exec` (violates ADR-015's spirit — shell injection surface).
- **Applicability & expiry**: Entire Phase 3 lifetime; revisit binary distribution (pinned versions, container images) in Phase 8.

## ADR-021: Finding dedup on a unique (tenantId, dedupKey) index; upserts never mix $set paths with $setOnInsert

- **Conclusion**: A finding's identity is its `dedupKey` (scanner + rule + file/line + repository, hashed deterministically). The Mongo repository enforces uniqueness with a compound unique index on `(tenantId, dedupKey)` and ingests via `bulkWrite` upserts — new rows insert with `status: OPEN`; re-reports bump `lastSeenAt` and refresh `scanId`/`severity`/`commitSha` without cloning. Duplicate notification outbox entries are likewise unique on `(tenantId, dedupKey)` (B7 idempotency).
- **Rationale & trade-offs**: Dedup must survive restarts and concurrency — only a database unique index guarantees that; in-memory fakes cannot. The live-MongoDB integration suite (Task C item 11) proved the value: it exposed that `scanId`/`severity`/`commitSha` were listed in both `$set` and `$setOnInsert` (Mongo rejects a path present in both operators on the insert path — "would create a conflict"), and that the timestamps plugin's injected `updatedAt` collided with an explicit `$setOnInsert.updatedAt` the same way. Every new-finding ingestion was broken and only real-database tests caught it.
- **Rejected alternatives**: Application-level dedup checks (race conditions), per-finding documents without an index (unbounded growth).
- **Applicability & expiry**: Entire project lifetime. **Hardening note**: Mongoose builds unique indexes asynchronously when models compile, so idempotency guarantees (A1/A2/B3/B7) have a startup race window; awaiting `Model.init()` (or `createIndexes()`) at startup is the recommended fix — deliberately deferred so a dirty database cannot block API startup, revisit in Phase 8.

## ADR-022: Security notifications use a durable outbox — PENDING means "not sent"

- **Conclusion**: Security email alerts are persisted outbox records (`securityNotifications`) that start PENDING and move to SENT only after the real email provider accepts the message; failures record `lastError` and cap attempts (3) before a terminal FAILED. A worker (`notification-delivery`) delivers pending entries, and a periodic sweep re-enqueues PENDING entries stuck past a staleness threshold. No provider configured? Entries honestly reach FAILED with an explanatory error — never silently "sent".
- **Rationale & trade-offs**: Honest delivery state is a spec requirement ("do not report as sent unless sent"). The outbox pattern gives at-least-once delivery with bounded retries and survives worker crashes (delivery state is in Mongo, not in memory). Trade-off: emails are asynchronous (eventual delivery), and duplicate emails are possible if the provider accepts but the SENT update fails — acceptable for security alerts, documented.
- **Rejected alternatives**: Direct in-request sending (latency + no retry), worker-only in-memory retry (lost on crash), marking SENT on provider-call-attempt (dishonest).
- **Applicability & expiry**: Phase 3 security alerts; reuse the pattern for general notifications (Phase 6).

## ADR-023: Release gates evaluate deterministically, server-side only

- **Conclusion**: Security policies (per tenant, optionally per project) are rule sets (`MAX_FINDINGS` severity thresholds, `BLOCK_SECRET`) evaluated exclusively by `SecurityPolicyService` from persisted evidence (open findings counts, secret findings) at deployment time. Clients can never submit a verdict — the gate route returns a computed decision with rule-by-rule results. Unknown severities can never satisfy a threshold (schema-enforced).
- **Rationale & trade-offs**: A client-computed gate is trivially bypassable; a server-side deterministic evaluation from the database is auditable and testable. Keeping evidence queries narrow (counts, not result sets) keeps gate evaluation cheap. Trade-off: gate semantics are fixed rule types until more rule kinds are needed.
- **Rejected alternatives**: Client-side policy evaluation (security hole), generic expression engines (attack surface + nondeterminism), evaluation during pipeline publish only (doesn't gate actual releases).
- **Applicability & expiry**: Phase 3 and beyond; extend rule types when Phase 5 deployment governance lands.

## ADR-024: DefectDojo integration is a documented deferral

- **Conclusion**: B8 (optional DefectDojo adapter) is deferred with a written rationale in `docs/DEFECTDOJO_DEFERRAL.md`. The existing primitives (secret store for API keys, `IntegrationRecord`-style config, outbox pattern for async export, SSRF-guarded HTTP client, audit sink) make a later adapter additive — no schema or API changes required.
- **Rationale & trade-offs**: DefectDojo is optional in the spec and there is no operator endpoint or deployment target in this environment; building an unverifiable adapter would violate the no-fabrication rule. Deferral documents the intended design so the work can resume without re-deciding anything.
- **Rejected alternatives**: Unverifiable adapter code (dead code), claiming completion (dishonest).
- **Applicability & expiry**: Until a DefectDojo instance is available for verification; revisit with Phase 5/6 integration work.

## ADR-025: Retention sweeps are tenant-scoped, terminal-only, and audited

- **Conclusion**: The worker runs a daily sweep (startup + 24 h interval) that iterates ACTIVE tenants and purges: findings last seen before `FINDINGS_RETENTION_DAYS` (default 90) and notifications in a terminal state (SENT/FAILED) older than `NOTIFICATION_RETENTION_DAYS` (default 30). PENDING notifications are never purged; every purge writes an audit record (`security.findings.purged` / `security.notifications.purged`). Per-tenant failures are isolated and logged — one tenant's error never aborts the sweep.
- **Rationale & trade-offs**: Unbounded finding/notification growth is an operational hazard (B9). Scoping deletion by tenant and terminal status preserves data-ownership guarantees and delivery guarantees (a PENDING email is still owed). Trade-off: sweeps add background load — they are bounded (tenant page size 100) and idempotent.
- **Rejected alternatives**: Single global delete (breaks tenant isolation + audit), purging PENDING notifications (loses owed deliveries), no retention at all (unbounded growth).
- **Applicability & expiry**: Phase 3 onward; retention days are configurable via worker env and may become per-tenant policy later.
