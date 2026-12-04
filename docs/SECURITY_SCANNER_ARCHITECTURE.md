# Security Scanner Architecture

How the platform runs Semgrep, Trivy, and Gitleaks — from the worker, through
a hardened subprocess runner, into normalized, deduplicated findings.

## Design principles

1. **Only workers run scanners.** `packages/scanners` is imported solely by
   background workers; the API server never spawns a scanner process.
2. **No shell, ever.** Commands are built as argument vectors and executed
   with `shell: false` — repository paths and options can never interpolate
   into a shell.
3. **No fake results.** A scan that cannot run fails honestly (FAILED /
   TIMED_OUT / INCOMPLETE) with an explanatory message; nothing is ever
   invented.
4. **Redact before persist.** Secret evidence is redacted inside the SDK,
   before findings leave the scanner package.

## Component map

```
Pipeline stage (SAST/SCA/SECRET_SCAN)
        │ dispatch (ExecutionService)
        ▼
SecurityScanService (apps/api) ──enqueue──▶ BullMQ "security-scans"
                                               │  (concurrency 1)
                                               ▼
worker processor (apps/worker) ──runScan──▶ packages/scanners
                                               │  adapters.ts  buildScannerCommand
                                               │  runner.ts     runCli (hardened)
                                               │  runScan.ts    orchestrate + normalize
                                               ▼
findings (redacted, normalized)
        │ ingest
        ▼
securityFindings repo (unique (tenantId, dedupKey) index) ──▶ SCC UI + gates + alerts
```

- `packages/scanners/src/adapters.ts` — per-scanner CLI knowledge:
  `buildScannerCommand(kind, request)` produces the argument vector (SARIF
  for Semgrep, JSON for Trivy, report file for Gitleaks), enforces a target
  argument length cap, and maps exit codes: `1` = findings found,
  `>= 2` = failure, `0` = clean. Gitleaks runs with `--no-git` so the
  checked-out tree is scanned as plain files — without it, Gitleaks refuses
  to scan a non-git directory and exits 0 with "no leaks found", a silent
  false-clean.
- `packages/scanners/src/runner.ts` — `runCli`: `spawn` with `shell: false`,
  a whitelisted environment, capped stdout/stderr (`DEFAULT_MAX_OUTPUT_BYTES`
  = 16 MiB), a configurable timeout (`DEFAULT_TIMEOUT_MS` = 15 min) with
  SIGTERM → SIGKILL escalation, and truncation flags instead of unbounded
  output.
- `packages/scanners/src/runScan.ts` — orchestrates checkout-agnostic scan
  runs: builds the command, runs it, parses output through the corresponding
  parser, applies finding limits, normalizes to the shared finding shape and
  redacts secret evidence.
- `apps/api/src/services/securityScanService.ts` — tenant-scoped scan CRUD,
  queueing (bounded), polling, cancellation, and stale-scan recovery; writes
  audit records for every action.
- `apps/api/src/services/securityFindingService.ts` — ingestion (idempotent
  per scan), dedup, status lifecycle, accepted-risk expiry; notifies on
  critical/secret findings.
- `apps/worker/src/processors.ts` (`security-scans`) — executes the SDK with
  concurrency 1, persists outcome + counts, never touches scanner stdout
  beyond the SDK.

## Outcome mapping (honest statuses)

| Scanner exit | Scan outcome |
| --- | --- |
| 0 | COMPLETED, 0 findings |
| 1 | COMPLETED, findings ingested |
| >= 2 | FAILED (stderr excerpt persisted) |
| timeout / killed | TIMED_OUT |
| output cap exceeded | INCOMPLETE (`truncated: true`) |
| cancelled | CANCELLED |

## Operational controls (B9)

- MAX_FINDINGS = 10,000 per scan; ingestion cap 10,000 per scan.
- Evidence capped at 500 chars and redacted for secret scanners.
- Scanner output capped at 16 MiB; run time capped at 15 min.
- Scan worker concurrency = 1 (one scanner at a time).
- Retention: findings last seen > `FINDINGS_RETENTION_DAYS` (default 90) and
  terminal notifications > `NOTIFICATION_RETENTION_DAYS` (default 30) are
  purged by the worker's daily, tenant-scoped, audited sweep.
- Every scan/finding transition is audit-logged.

## Installing the scanner binaries

The platform shells out to the vendor CLIs. The canonical way to run scans is
the **worker Docker image** (`infrastructure/docker/Dockerfile.worker`), which
ships the pinned, checksum-verified toolchain on PATH:

- `git` (Alpine package) — required by Semgrep, which only scans files
  *tracked by git*.
- **Semgrep 1.188.0** (pip, pinned)
- **Trivy 0.70.0** (GitHub release tarball, SHA-256 verified)
- **Gitleaks 8.21.2** (GitHub release tarball, SHA-256 verified)

To run scans on a bare host instead, install the binaries on the worker host
and ensure they are on the worker's `PATH`:

**Semgrep (SAST)** — https://semgrep.dev/docs/getting-started

```bash
# macOS / Linux
python3 -m pip install semgrep
# or the standalone binary:
#   https://github.com/semgrep/semgrep/releases (put `semgrep` on PATH)

# Windows (PowerShell)
pip install semgrep
```

Verify: `semgrep --version`

**Trivy (SCA)** — https://aquasecurity.github.io/trivy

```bash
# Linux
sudo apt install trivy            # or: brew install trivy (macOS)
# Standalone binary: https://github.com/aquasecurity/trivy/releases
```

Verify: `trivy --version`

**Gitleaks (secrets)** — https://github.com/gitleaks/gitleaks

```bash
# macOS / Linux
brew install gitleaks             # or download from GitHub releases
```

Verify: `gitleaks version`

Configuration expectations (see `apps/worker` env / `.env.example`):

- The adapters detect the binaries via PATH. If they are absent, scans
  **fail honestly** with a clear "scanner binary not found" error — no
  fabricated results.
- Worker limits: `MAX_FINDINGS`, `MAX_EVIDENCE_CHARS`,
  `DEFAULT_MAX_OUTPUT_BYTES`, `DEFAULT_TIMEOUT_MS` (env-configurable).
- Run the end-to-end acceptance (Task C item 12) against an **authorized
  test repository only** after installing the binaries, then record actual
  results in `docs/TEST_RESULTS.md`.
- Trivy version caveat (found during the gap-2 image build): several
  releases (v0.52.x–v0.65.x) publish **no** `Linux-64bit.tar.gz` assets, so
  unpinned "latest" download URLs 404. The image pins a version verified to
  carry assets and verifies the tarball checksum before extracting.
- The image sets `NODE_ENV=production`, so npm automatically omits
  devDependencies during `npm ci`. To run test suites inside the image, use
  `npm ci --include=dev` (see the live suite command below).

## Testing strategy

- **Contract tests** (`packages/scanners`): command construction per scanner,
  exit-code mapping, parser behavior on valid and malformed JSON/SARIF,
  runner caps/timeouts/kill escalation (with a fake binary).
- **Service tests** (`apps/api`): orchestration, retries, timeout, cancel,
  recovery, ingestion dedup, lifecycle — all against in-memory fakes.
- **Live-Mongo integration tests** (`apps/api`, `npm run test:integration`):
  repo behavior incl. unique-index dedup and retention against a real
  MongoDB.
- **Live scanner suite** (`packages/scanners`,
  `test/live.integration.test.ts`, gap 9): executes the REAL Semgrep/Trivy/
  Gitleaks binaries through the production `runScan` path against committed
  git fixtures (an eval() sink, a vulnerable lodash lockfile, a seeded AWS
  key). Canonical environment is the worker Docker image:

  ```bash
  docker build -f infrastructure/docker/Dockerfile.worker -t premortem-worker .
  docker run --rm -u root --entrypoint sh premortem-worker -c '
    cd /app &&
    npm ci --no-audit --no-fund --include=dev >/dev/null 2>&1 &&   # NODE_ENV=production omits dev deps by default
    trivy image --download-db-only >/dev/null 2>&1 &&              # pre-warm the vuln DB
    node_modules/.bin/vitest run \
      --config /app/packages/scanners/vitest.integration.config.ts \
      --root /app/packages/scanners'
  ```

  Suite behaviors worth knowing (all verified live): each binary's reported
  version is checked against the `Dockerfile.worker` pins and a mismatch
  skips honestly (the suite is authoritative only against the pinned
  toolchain); Semgrep only scans files **tracked by git** and its `auto`
  pack ignores constant-propagated eval() calls; Trivy maps exact versions
  from lockfiles (a bare package.json yields no results); Gitleaks matches
  `AKIA[0-9A-Z]{16}` (base64 output does not match). When a required
  external resource (registry / vuln DB) is unavailable, the affected test
  skips honestly instead of passing.

## Optional: DefectDojo export (B8)

Deferred with a documented implementation path — see
`docs/DEFECTDOJO_DEFERRAL.md`. When a DefectDojo instance becomes available,
the adapter will reuse the secret store, outbox pattern, and SSRF-guarded
HTTP client described there.
