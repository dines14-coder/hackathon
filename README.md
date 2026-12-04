# Pre-Mortem AI

**Intelligent DevSecOps, Predictive Risk & Production Reliability Platform**

Pre-Mortem AI is a unified, extensible DevSecOps control plane that helps development, QA, security, DevOps and operations teams identify potential failures before deployment, execute controlled releases, detect operational problems and investigate incidents efficiently.

Development follows the master specification in [docs/MASTER_SPECIFICATION.md](docs/MASTER_SPECIFICATION.md) and is delivered in eight phases — see [docs/IMPLEMENTATION_PLAN.md](docs/IMPLEMENTATION_PLAN.md) and the current status in [docs/DEVELOPMENT_STATUS.md](docs/DEVELOPMENT_STATUS.md).

## Repository layout — split deploy

The codebase is split into two independently deployable halves:

```
premortem-ai/
- backend/     Node.js + Express + TypeScript REST API, BullMQ worker,
               shared/connector/scanner packages, Dockerfiles and compose
               stacks (MongoDB + Redis + API + worker)
- frontend/    React + TypeScript + Vite + Tailwind CSS SPA, its own copy of
               the shared package, nginx image and compose stack
- scripts/     Development and verification helper scripts
- docs/        Specification, plan, architecture decisions, status, test results
```

Each half is self-contained (own `package.json`, lockfile, `tsconfig.base.json`,
`.env.example`, Dockerfiles and compose file) so the **frontend and backend can
be built, tested and deployed completely separately**:

- `backend/` → API + worker images (`premortem-api`, `premortem-worker`) — see [backend/README.md](backend/README.md)
- `frontend/` → web image (`premortem-web`, nginx serving the SPA) — see [frontend/README.md](frontend/README.md)

When deployed separately, point the frontend at the deployed API with the
`API_UPSTREAM` build argument / `.env` variable (see [frontend/README.md](frontend/README.md)).

## Prerequisites

- Node.js >= 20
- npm >= 10
- Docker + Docker Compose (for the full local stack) — or a MongoDB 7 instance and a Redis 7 instance

## Quick start (Docker, combined local stack)

```bash
# Backend: databases + API + worker
cd backend
cp .env.example .env      # then set JWT_SECRET, SECRET_ENCRYPTION_KEY, ADMIN_EMAIL, ADMIN_PASSWORD
docker compose up --build

# Frontend: nginx web app (proxies to the API over the shared network)
cd ../frontend
cp .env.example .env
docker compose up --build   # http://localhost
```

## Quick start (local development)

```bash
# Backend: databases + dev API + dev worker
cd backend
npm install
cp .env.example .env
docker compose up -d mongo redis
npm run dev:api      # API on http://localhost:4000
npm run dev:worker   # worker on http://localhost:4002 (separate terminal)

# Frontend: Vite dev server with API proxy
cd ../frontend
npm install
npm run dev          # http://localhost:5173
```

## Checks

```bash
npm run typecheck   # backend + frontend typechecks
npm test            # backend + frontend unit tests
```
