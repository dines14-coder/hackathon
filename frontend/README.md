# Pre-Mortem AI — Frontend

Self-contained frontend half of the platform: React SPA + its own copy of the
`@premortem/shared` package + nginx image. Deploys independently from the
backend (see [../backend](../backend)).

## Layout

```
frontend/
- apps/
  - web/      React + TypeScript + Vite + Tailwind CSS SPA
- packages/
  - shared/   Local copy of shared types/Zod schemas/roles/permissions
- infrastructure/docker/   Dockerfile.web, nginx.conf.template
- docker-compose.yml       Web stack (nginx on host port 80 → container 8080)
```

## Local development

```bash
npm install
npm run dev          # Vite dev server → http://localhost:5173
```

The Vite dev server proxies `/api` and `/socket.io` to
`http://localhost:4000`, so run the backend dev API in parallel.

## Build

```bash
npm run build        # typecheck + production bundle → apps/web/dist
```

## Docker deployment

```bash
cp .env.example .env
docker compose up --build
```

The image bundles nginx that serves the SPA and proxies `/api`, `/api-docs`
and `/socket.io` to the API upstream set by the `API_UPSTREAM` build argument
(compose passes it through from `.env`):

- **Combined local stack (default):** `API_UPSTREAM=http://api:4000` — start
  the backend compose stack first; both stacks share the `premortem-net`
  network.
- **Separate deployment:** point at the deployed API, e.g.
  `API_UPSTREAM=https://api.yourdomain.com`, then rebuild:
  `docker compose up -d --build`. The web container can then run on any host
  with no backend dependency.

### Deploying to a static host (Vercel / Netlify / S3+CDN)

The SPA is fully static. Build with `npm run build` and publish
`apps/web/dist`; set `VITE_API_BASE_URL=https://api.yourdomain.com/api/v1`
at build time so the browser calls the API directly (make sure the API's
`CORS_ORIGIN` includes your frontend origin).

## Checks

```bash
npm run typecheck
npm test
```
