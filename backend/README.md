# Pre-Mortem AI — Backend

Self-contained backend half of the platform: REST API, BullMQ worker and the
shared/connector/scanner packages. Deploys independently from the frontend
(see [../frontend](../frontend)).

## Layout

```
backend/
- apps/
  - api/      Node.js + Express + TypeScript REST API (MongoDB, Redis, Socket.IO)
  - worker/   BullMQ background worker (pipelines, scans, monitoring, alerts, notifications)
- packages/
  - shared/      Shared types, Zod schemas, roles/permissions, constants
  - connectors/  Connector SDK and providers (SCM, CI, issue tracker)
  - scanners/    Scanner adapters (Semgrep, Trivy, Gitleaks, SARIF ingestion)
- infrastructure/docker/   Dockerfile.api, Dockerfile.worker, mongo-init.js
- docker-compose.yml        Dev stack: mongo + redis + api + worker
- docker-compose.prod.yml   Hardened production stack (no host ports, auth required)
```

## Local development

```bash
npm install
cp .env.example .env        # set JWT_SECRET, SECRET_ENCRYPTION_KEY, ADMIN_EMAIL, ADMIN_PASSWORD
docker compose up -d mongo redis   # databases only
npm run dev:api             # API      → http://localhost:4000
npm run dev:worker          # worker   → http://localhost:4002 (separate terminal)
```

- API docs (Swagger): http://localhost:4000/api-docs
- Worker health: http://localhost:4002/health

## Docker deployment

```bash
docker compose up --build          # development stack (localhost-bound)
docker compose -f docker-compose.prod.yml up --build   # hardened production stack
```

The prod stack requires `MONGO_INITDB_ROOT_PASSWORD`, `MONGO_APP_PASSWORD`,
`REDIS_PASSWORD`, `JWT_SECRET`, `SECRET_ENCRYPTION_KEY` and `CORS_ORIGIN`
(set `CORS_ORIGIN` to the frontend origin). The API and worker are internal
only; expose them through a reverse proxy (the frontend's nginx image does
this) or a load balancer.

## Checks

```bash
npm run typecheck          # all backend workspaces
npm test                   # unit tests (no external services)
npm run test:integration   # integration tests (requires MongoDB + Redis)
```
