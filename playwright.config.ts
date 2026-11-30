import { defineConfig, devices } from "@playwright/test";

import {
  E2E_BASE_URL,
  E2E_PORT,
  e2eServerEnv,
} from "./tests/e2e/support/environment.mjs";

/**
 * End-to-end tests run against a production build served locally, with its
 * own database (`<name>_e2e`, rebuilt every run) and the Mailpit container
 * for email. Needs `npm run services:up`.
 */
export default defineConfig({
  testDir: "./tests/e2e",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  reporter: process.env.CI ? "github" : "list",
  timeout: 60_000,
  // Sign-up and sign-in hash a password with Argon2 and send mail; under
  // parallel load on a cold server that can exceed the 5-second default.
  expect: { timeout: 15_000 },
  use: {
    baseURL: E2E_BASE_URL,
    trace: "on-first-retry",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    command: `node tests/e2e/support/prepare-database.mjs && npm run build && npm run start -- --port ${E2E_PORT}`,
    url: `${E2E_BASE_URL}/api/health`,
    env: e2eServerEnv(),
    // Never reuse a running server: it might be a dev server on the
    // development database.
    reuseExistingServer: false,
    timeout: 300_000,
  },
});
