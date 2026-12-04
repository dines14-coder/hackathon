import { defineConfig } from "vitest/config";

/**
 * Dedicated config for backend-to-database integration suites (Task C,
 * item 11). These need a live MongoDB instance and are excluded from the
 * default unit-test run (see vitest.config.ts).
 */
export default defineConfig({
  test: {
    environment: "node",
    include: ["src/**/*.integration.test.ts"],
    // Real database round-trips get generous budgets.
    hookTimeout: 60_000,
    testTimeout: 60_000,
  },
});
