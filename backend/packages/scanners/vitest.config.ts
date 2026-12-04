import { defineConfig } from "vitest/config";

export default defineConfig({
  // Root pinned to the config location so include/exclude patterns resolve
  // the same regardless of the invoking cwd.
  root: __dirname,
  test: {
    environment: "node",
    include: ["test/**/*.test.ts"],
    // Live scanner suites need real binaries and network resources; they run
    // via `npm run test:integration` (see vitest.integration.config.ts).
    exclude: ["test/**/*.integration.test.ts"],
    hookTimeout: 20_000,
    testTimeout: 20_000,
  },
});
