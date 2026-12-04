# Connector SDK (`@premortem/connectors`)

The Connector SDK is the only way application code talks to external developer tools. It defines provider definitions, capability interfaces, the guarded HTTP transport, an error taxonomy, and the bundled GitHub SCM + GitHub Actions connectors.

**Workspace**: `packages/connectors` — consumed by both `apps/api` (marketplace, webhooks, execution) and `apps/worker` (processors) via npm workspace linking.

## Design principles

1. **No database access in connectors.** A connector receives everything it needs through `ConnectorRuntime` — tenant id, integration id, instance config, decrypted secrets, an HTTP client, and an audit callback. Persistence is the caller's job.
2. **Secrets flow one way.** The API decrypts credentials from the encrypted secret store and injects them into the runtime; connectors never read storage and never log secret values.
3. **All network I/O goes through the guarded HTTP client.** No raw `fetch` anywhere in connector code.
4. **Errors are typed.** Every failure surfaces as a `ConnectorError` with one of eight codes; callers map codes to HTTP responses or queue retries without string-matching.

## Package layout

| Export | Purpose |
| --- | --- |
| `@premortem/connectors` | Registry (`getConnector`, `listConnectors`) and definitions |
| `@premortem/connectors/types` | `ConnectorDefinition`, `ConnectorInstance`, `ConnectorRuntime`, capability interfaces, HTTP types |
| `@premortem/connectors/errors` | `ConnectorError` + `ConnectorErrorCode` |
| `@premortem/connectors/http` | `createGuardedHttpClient`, `isAllowedHost`, `DEFAULT_ALLOWED_HOSTS` |
| `@premortem/connectors/github/scm` | `createGitHubScmConnector`, `githubScmDefinition` |
| `@premortem/connectors/github/ci` | `createGitHubCiConnector`, `githubCiDefinition` |
| `@premortem/connectors/registry` | Definition registry |

## Core types (abridged)

```ts
interface ConnectorDefinition {
  id: string;                 // e.g. "github-scm", "github-ci"
  name: string;
  category: ConnectorCategory; // SCM | CI | CD | SECURITY_SCANNING | NOTIFICATIONS | ...
  capabilities: string[];      // e.g. "scm.repos.list", "ci.workflows.trigger"
  configFields: ConfigField[];     // user-editable, non-secret
  credentialFields: CredentialField[]; // secret, encrypted at rest
  create(runtime: ConnectorRuntime): ConnectorInstance;
  verifyWebhook?(...): boolean;  // HMAC verification when the provider signs webhooks
}

interface ConnectorRuntime {
  tenantId: string;
  integrationId: string;
  config: Record<string, string>;
  secrets: Record<string, string>;   // decrypted per call, never persisted by the connector
  http: HttpClient;                  // SSRF-guarded
  audit(event: ConnectorAuditEvent): void;
}
```

### SCM capability

`listRepositories(opts)`, `getRepository(repo)`, `listBranches(repo)`, `listCommits(repo, opts)`, `listPullRequests(repo, opts)`, `getFile(repo, path, ref?)` — returning `ScmRepository`, `ScmBranch`, `ScmCommit`, `ScmPullRequest`, `ScmChangedFile` records.

### CI capability

`listWorkflows(repo)`, `triggerWorkflow(repo, workflowId, ref, inputs?)` → `{ runId?, accepted }`, `getRun(repo, runId)`, `listRuns(repo, { branch?, status?, limit? })`, `cancelRun(repo, runId)`, `getJobs(repo, runId)` — returning `CiWorkflow`, `CiRun`, `CiJob` records. `CiRun.status` is already normalized to the platform's uniform `ExecutionStatus` (PENDING/RUNNING/SUCCEEDED/FAILED/CANCELLED/UNKNOWN).

## Error taxonomy

| Code | Meaning | Retryable | Typical HTTP mapping |
| --- | --- | --- | --- |
| `AUTH_FAILED` | bad/expired/revoked credentials | no | 400 (config problem) |
| `RATE_LIMITED` | provider rate limit | yes | 429 |
| `TIMEOUT` | request exceeded the bound | yes | 504 |
| `NOT_FOUND` | resource does not exist upstream | no | 404 |
| `CONFIG_INVALID` | bad instance config / SSRF-blocked URL | no | 400 |
| `UPSTREAM_ERROR` | provider 5xx / network failure | yes | 502 |
| `WEBHOOK_INVALID` | signature/headers rejected | no | 400 |
| `CAPABILITY_UNSUPPORTED` | capability not implemented by connector | no | 400 |

The worker uses `retryable` to decide whether to rethrow (BullMQ retries) or mark the job FAILED. The API maps codes to HTTP statuses without leaking upstream response bodies into error messages beyond the provider's own error string.

## Guarded HTTP client (SSRF defense)

`createGuardedHttpClient({ allowlist, allowLocalhost, timeoutMs, fetchImpl })`:

- **HTTPS only** — plain HTTP is refused unless loopback is explicitly allowed (non-production only; used by mock servers in tests).
- **Hostname allowlist** — checked against the literal hostname before any connection (mitigates DNS rebinding). Defaults: `api.github.com`, `github.com`, `raw.githubusercontent.com`, `objects.githubusercontent.com`.
- **Redirects refused** (`redirect: "error"`).
- **Bounded timeouts** via `AbortSignal.timeout` — timeouts become retryable `TIMEOUT` errors.

## GitHub connectors

### SCM (`github-scm`)

- Backed by the GitHub REST API (`/repos`, `/repos/{repo}/branches`, `/commits`, `/pulls`, `/contents`).
- Credential: personal access token (`token`).
- `verifyWebhook` implements HMAC-SHA256 (`X-Hub-Signature-256`) verification with constant-time comparison; events: `push`, `pull_request`, `pull_request_review`, `merge` (see `apps/api/src/routes/webhooks.ts` for ingestion).

### CI (`github-ci`)

- Backed by GitHub Actions REST (`/actions/workflows`, `/actions/workflows/{id}/dispatches`, `/actions/runs`, `/actions/runs/{id}`, `/actions/runs/{id}/cancel`, `/actions/runs/{id}/jobs`).
- Status mapping (`mapCiStatus`): `queued/in_progress/pending/requested/waiting` → RUNNING; `completed + success` → SUCCEEDED; `completed + failure/timed_out/startup_failure` → FAILED; `completed + cancelled/skipped` → CANCELLED; anything else → UNKNOWN.
- `triggerWorkflow` dispatches a `workflow_dispatch` — GitHub returns 204 **without a run id**. Callers that need a run id must poll `listRuns` and match workflow id + start time (the execution service does exactly this; see PIPELINE_ARCHITECTURE.md).

## Writing a new connector

1. Implement `ConnectorDefinition` (declare config/credential fields and capabilities honestly — the catalog renders them).
2. Implement `ConnectorInstance` with `testConnection()` and the capability methods; always use `runtime.http` and `runtime.audit`.
3. Register it in the registry (`registry.ts`) so the marketplace catalog and publish validation see it.
4. Map provider errors to `ConnectorError` codes — never let raw exceptions escape.
5. Add unit tests with an injected `fetchImpl` (see `packages/connectors/src/http.test.ts` and the route tests' stateful stubs in `apps/api/src/tests/`).

## Testing

- SDK unit tests: `packages/connectors/src/http.test.ts` (SSRF guard, error mapping) — 10 tests.
- Provider behavior tests with a stateful GitHub HTTP stub: `apps/api/src/tests/connectors/github.test.ts` (14) and `apps/api/src/tests/routes/executions.routes.test.ts` (10).
- Marketplace + webhook ingestion: `apps/api/src/tests/routes/integrations.routes.test.ts` (15), `apps/api/src/tests/routes/webhooks.routes.test.ts` (6).
