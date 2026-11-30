import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
      // `server-only` throws when imported outside a React Server
      // environment. Tests run in plain Node, so it is stubbed.
      "server-only": fileURLToPath(
        new URL("./tests/stubs/server-only.ts", import.meta.url),
      ),
    },
  },
  test: {
    environment: "node",
    restoreMocks: true,
    projects: [
      {
        // Pure logic, colocated with the code. No database, no network.
        extends: true,
        test: {
          name: "unit",
          include: ["src/**/*.test.ts", "src/**/*.test.tsx"],
        },
      },
      {
        // Runs against a real PostgreSQL database (`<name>_test`) that is
        // dropped, recreated and migrated before each run. Needs `db:up`.
        extends: true,
        test: {
          name: "integration",
          include: ["tests/integration/**/*.test.ts"],
          globalSetup: ["tests/integration/support/global-setup.ts"],
          setupFiles: ["tests/integration/support/setup-env.ts"],
          testTimeout: 20_000,
          hookTimeout: 60_000,
          // One file at a time: they share one database, and some assert on
          // rows that are global by nature (the unattributed rate-limit
          // bucket), so running files concurrently would make them racy.
          fileParallelism: false,
        },
      },
    ],
  },
});
