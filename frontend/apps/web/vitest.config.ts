import { defineConfig } from "vitest/config";

// No React plugin needed: vitest transforms TSX via esbuild and reads
// `jsx: "react-jsx"` from tsconfig.json. Keeping the plugin out avoids
// duplicate-vite type conflicts between vite 6 and vitest's bundled vite.
export default defineConfig({
  test: {
    environment: "jsdom",
    include: ["src/**/*.test.{ts,tsx}"],
    setupFiles: ["src/tests/setup.ts"],
  },
});
