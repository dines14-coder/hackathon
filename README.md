# Pre-Mortem AI

**Intelligent DevSecOps, Predictive Risk & Production Reliability Platform**

Pre-Mortem AI is a unified, extensible DevSecOps control plane that helps development, QA, security, DevOps and operations teams identify potential failures before deployment, execute controlled releases, detect operational problems and investigate incidents efficiently.

This repository is a TypeScript monorepo (npm workspaces). Development follows the master specification in [docs/MASTER_SPECIFICATION.md](docs/MASTER_SPECIFICATION.md) and is delivered in eight phases — see [docs/IMPLEMENTATION_PLAN.md](docs/IMPLEMENTATION_PLAN.md) and the current status in [docs/DEVELOPMENT_STATUS.md](docs/DEVELOPMENT_STATUS.md).

## Repository layout

```
premortem-ai/
- apps/
  - web/      React + TypeScript + Vite + Tailwind CSS frontend
  - api/      Node.js + Express + TypeScript REST API (MongoDB, Redis)
  - worker/   BullMQ background worker process
- packages/
  - shared/   Shared types, Zod schemas, roles/permissions, constants
- infrastructure/
  - docker/   Dockerfiles and nginx configuration
- scripts/    Development and verification helper scripts
- docs/       Specification, plan, architecture decisions, status, test results
- docker-compose.yml
```

Phase 2+ packages (`connector-sdk`, `ai-gateway`, `risk-engine`, `policy-engine`, `event-schemas`, `connectors/*`) are planned in the implementation backlog and do not exist yet — the UI shows them as labeled "unavailable" states, never as fake functionality.

## Prerequisites

- Node.js >= 20
- npm >= 10
- Docker + Docker Compose (for the full local stack) — or a MongoDB 7 instance and a Redis 7 instance

## Quick start (Docker)

```bash
cp .env.example .env      # then set JWT_SECRET, SECRET_ENCRYPTION_KEY, ADMIN_EMAIL, ADMIN_PASSWORD
docker compose up --build
```

- Web UI: http://localhost:5173
- API: http://localhost:4000/api/v1
- API docs (Swagger): http://localhost:4000/api-docs
- Worker health: http://localhost:4002/health

The bootstrap administrator is created from `ADMIN_EMAIL` / `ADMIN_PASSWORD` on first startup. Log in with those credentials.

## Quick start (local development)

```bash
npm install
docker compose up -d mongo redis     # infrastructure only
npm run dev:api                       # http://localhost:4000
npm run dev:web                       # http://localhost:5173 (proxies /api to the API)
npm run dev:worker                    # optional
```

## Testing

```bash
npm test                 # unit + component tests (no external services required)
npm run test:integration # integration tests (requires running MongoDB + Redis)
npm run typecheck        # TypeScript checks across all workspaces
```

## Security notes

- All authorization is enforced server-side; the frontend only hides what the server already denies.
- Refresh tokens are rotated, stored hashed, and reused-token detection revokes the whole token family.
- Secrets (integration credentials, API keys) are stored AES-256-GCM encrypted via a pluggable secret-store interface.
- The AI Security Gateway (Phase 4) is the only path for AI provider access; its data-classification policy schema is in place from Phase 1.

See [docs/ARCHITECTURE_DECISIONS.md](docs/ARCHITECTURE_DECISIONS.md) for recorded decisions and [docs/TEST_RESULTS.md](docs/TEST_RESULTS.md) for executed test results.
