import { defineConfig, devices } from "@playwright/test";

import {
  E2E_BASE_URL,
  E2E_PORT,
  e2eServerEnv,
} from "./tests/e2e/support/environment.mjs";

/**
 * How many tests run at once.
 *
 * Each worker is a browser process, and many tests open several browser
 * contexts (one per signed-in user), all against one production server and
 * one database. Playwright's own default is half the logical CPU cores,
 * which on a machine with many cores and little memory is far more than it
 * can hold. So:
 *
 * - Locally the default is 2, which is what the suite is run and timed with.
 * - `PLAYWRIGHT_WORKERS` overrides it, locally or in CI. It must be a
 *   positive whole number; anything else stops the run with an explanation
 *   rather than quietly running with a count nobody chose.
 * - In CI, without the variable, Playwright's default is left as it was: CI
 *   machines are sized for the job, and this file should not change how a
 *   pipeline behaves as a side effect.
 *
 * `--workers` on the command line still takes precedence over all of this.
 */
const LOCAL_WORKERS = 2;

function workerCount(): number | undefined {
  const requested = process.env.PLAYWRIGHT_WORKERS;
  // Unset, or set to nothing (how some shells clear a variable): no override.
  if (requested === undefined || requested === "") return process.env.CI ? undefined : LOCAL_WORKERS;
  if (!/^[1-9]\d{0,2}$/.test(requested)) {
    throw new Error(`PLAYWRIGHT_WORKERS must be a positive whole number (for example 2), but it is ${JSON.stringify(requested)}.`);
  }
  return Number(requested);
}

/**
 * End-to-end tests run against a production build served locally, with its
 * own database (`<name>_e2e`, rebuilt every run) and the Mailpit container
 * for email. Needs `npm run services:up`.
 */
export default defineConfig({
  testDir: "./tests/e2e",
  fullyParallel: true,
  workers: workerCount(),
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
