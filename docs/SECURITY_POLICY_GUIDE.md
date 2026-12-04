# Security Policy Guide

Security policies turn scan findings into **deterministic release-gate
decisions**. This guide covers the rule model, evaluation semantics, the API,
and how policies plug into pipelines.

## Concepts

- **Policy** — a named rule set owned by a tenant. Policies are either
  tenant-wide or scoped to one project (`projectId`). Only `enabled`
  policies participate in gates.
- **Rule** — one check inside a policy (max 20 per policy). Two rule types
  exist today:

  | Type | Meaning |
  | --- | --- |
  | `MAX_FINDINGS` | Block when the repository has **open findings at `severity` or worse** (OPEN/CONFIRMED) exceeding `limit`. `UNKNOWN` can never satisfy a threshold. |
  | `BLOCK_SECRET` | Block when any **open secret finding** exists for the repository. |

- **Gate** — a one-shot evaluation that combines every applicable enabled
  policy rule into a single verdict: `APPROVED`, `WARNING`, or `BLOCKED`
  (worst rule wins).

## Evaluation semantics (why you can trust it)

- **Server-side only.** Clients request an evaluation; they never submit a
  verdict. `SecurityPolicyService.evaluate` reads policies and persisted
  findings itself.
- **Deterministic.** The same persisted evidence always yields the same
  verdict — evaluation reads the database (open finding counts, secret
  findings) through evidence queries (`countOpenByRepository`,
  `listByRepository`); no randomness, no client input affects the outcome
  beyond `repository`/`projectId` scope selection.
- **Threshold interpretation.** `MAX_FINDINGS` with `severity: "HIGH"`,
  `limit: 5` blocks when open findings at HIGH **or worse** (HIGH, CRITICAL)
  exceed 5. MEDIUM-and-below findings never satisfy a HIGH threshold.
- **Applicability.** A tenant-wide policy applies to every evaluation of the
  tenant; a project-scoped policy applies only when the evaluation names that
  project. Policies from other tenants can never apply (repo queries are
  tenant-scoped).

## API

Mounted under `/api/v1/security/policies` (requires `security:read` /
`security:write` permissions):

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/policies` | List policies (filter by project / enabled) |
| POST | `/policies` | Create a policy (zod-validated body) |
| GET | `/policies/:id` | Fetch one policy |
| PATCH | `/policies/:id` | Update a policy |
| DELETE | `/policies/:id` | Delete a policy |
| POST | `/policies/evaluate` | Run the release gate |

### Example: create a blocking policy

```json
POST /api/v1/security/policies
{
  "name": "Production release gate",
  "projectId": "proj_01H…",
  "rules": [
    { "type": "MAX_FINDINGS", "severity": "HIGH", "limit": 0 },
    { "type": "BLOCK_SECRET" }
  ],
  "enabled": true
}
```

This policy blocks any release of the project that has any open HIGH/CRITICAL
finding or any open secret finding.

### Example: gate evaluation

```json
POST /api/v1/security/policies/evaluate
{ "repository": "acme/api", "projectId": "proj_01H…", "branch": "main" }
```

Response (shape):

```json
{
  "verdict": "BLOCKED",
  "checks": [
    {
      "policyId": "…", "policyName": "Production release gate",
      "rule": { "type": "MAX_FINDINGS", "severity": "HIGH", "limit": 0 },
      "verdict": "BLOCKED",
      "detail": "2 open findings at HIGH or worse (limit 0)"
    }
  ]
}
```

## Pipelines

- The **DEPLOYMENT** pipeline stage dispatches the release gate at execution
  time: a BLOCKED verdict fails the stage with the per-rule detail attached;
  APPROVED lets it succeed. The web `PipelineDetail` editor configures the
  deployment stage's gate options.
- SAST / SCA / SECRET_SCAN stages feed the gate: their findings land in the
  findings store, which is exactly what gate rules count.

## Worked example

1. A SECRET_SCAN stage finds `aws_access_key` in `acme/api` (OPEN, CRITICAL).
2. The release's DEPLOYMENT stage runs the gate.
3. `BLOCK_SECRET` (tenant-wide) and `MAX_FINDINGS HIGH limit 0`
   (project-scoped) both evaluate against the findings store.
4. Verdict: BLOCKED — the deployment stage fails and a GATE_BLOCKED security
   notification goes out to the tenant's security roles (outbox, see
   `PHASE_3_IMPLEMENTATION_REPORT.md` §B7).

## Related docs

- `docs/SECURITY_SCANNER_ARCHITECTURE.md` — how findings are produced.
- `docs/ARCHITECTURE_DECISIONS.md` — ADR-023 (deterministic server-side
  gates), ADR-021 (dedup evidence model).
- `docs/TEST_RESULTS.md` — gate enforcement test coverage (Task C item 7).
