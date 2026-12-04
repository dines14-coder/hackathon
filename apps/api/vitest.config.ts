import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
    // Integration suites need live MongoDB/Redis and run via `npm run test:integration`.
    exclude: ["src/**/*.integration.test.ts"],
    hookTimeout: 20000,
  },
});
