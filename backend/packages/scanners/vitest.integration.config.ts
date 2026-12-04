import { defineConfig } from "vitest/config";

/**
 * Dedicated config for live scanner integration suites (gap 9). These
 * execute the real Semgrep/Trivy/Gitleaks binaries through the production
 * runScan path and are excluded from the default unit-test run.
 *
 * Canonical environment is the worker Docker image
 * (infrastructure/docker/Dockerfile.worker), which ships the pinned
 * toolchain on PATH. First runs download rule packs / vulnerability DBs,
 * so timeouts are deliberately generous.
 */
export default defineConfig({
  // Root pinned to the config location so the suite runs identically from
  // the workspace root (npm run test:integration at the monorepo root) and
  // from inside the worker Docker image (invoked from /app).
  root: __dirname,
  test: {
    environment: "node",
    include: ["test/**/*.integration.test.ts"],
    hookTimeout: 60_000,
    testTimeout: 20 * 60_000,
  },
});
