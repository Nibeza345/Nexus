// Captures the screenshots in docs/screenshots from the seeded demo
// organization: `npm run screenshots`.
//
// Before running it:
//   1. npm run services:up && npm run db:deploy && npm run db:seed
//   2. npm run build && npm run start        (or npm run dev)
//
// It signs in once as the demo owner, reads only, and writes PNG files. Every
// name and address in the pictures comes from prisma/seed.ts and is invented.
// SCREENSHOT_BASE_URL overrides the address of the running application.
import { mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";

import { chromium } from "@playwright/test";

const BASE_URL = (process.env.SCREENSHOT_BASE_URL ?? "http://localhost:3000").replace(/\/$/, "");
const ORGANIZATION = "nexus-demo";
const EMAIL = "owner@nexus-demo.example";
const PASSWORD = "nexus-demo-password";
const OUTPUT = fileURLToPath(new URL("../docs/screenshots/", import.meta.url));

const DESKTOP = { width: 1280, height: 800 };
const PHONE = { width: 390, height: 844 };

/** name, path within the organization, colour scheme, viewport. */
const SHOTS = [
  ["dashboard", "", "light", DESKTOP],
  ["projects", "/projects", "light", DESKTOP],
  ["finance-overview", "/finance", "light", DESKTOP],
  ["invoices", "/finance/invoices", "light", DESKTOP],
  ["analytics", "/analytics", "dark", DESKTOP],
  ["notifications", "/notifications", "light", DESKTOP],
  ["settings", "/settings", "light", DESKTOP],
  ["projects-phone", "/projects", "dark", PHONE],
];

await mkdir(OUTPUT, { recursive: true });
const browser = await chromium.launch();
let failed = false;
try {
  // Sign in once and reuse the session for every picture.
  const first = await browser.newContext({ baseURL: BASE_URL, viewport: DESKTOP });
  const page = await first.newPage();
  await page.goto("/sign-in");
  await page.getByLabel("Email").fill(EMAIL);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL((url) => !url.pathname.startsWith("/sign-in"), { timeout: 30_000 });
  const storageState = await first.storageState();
  await first.close();

  for (const [name, path, colorScheme, viewport] of SHOTS) {
    const context = await browser.newContext({ baseURL: BASE_URL, viewport, colorScheme, storageState, reducedMotion: "reduce" });
    const shot = await context.newPage();
    const response = await shot.goto(`/${ORGANIZATION}${path}`, { waitUntil: "networkidle" });
    if (!response || response.status() !== 200) throw new Error(`${path || "/"} answered ${response?.status() ?? "nothing"}`);
    // Charts draw after the page loads; give them a moment to settle.
    await shot.waitForTimeout(1200);
    await shot.screenshot({ path: `${OUTPUT}${name}.png`, type: "png" });
    console.log(`docs/screenshots/${name}.png`);
    await context.close();
  }
} catch (error) {
  failed = true;
  console.error("Could not capture the screenshots:", error instanceof Error ? error.message : error);
  console.error(`Is the application running at ${BASE_URL}, and has "npm run db:seed" been run?`);
} finally {
  await browser.close();
}
process.exit(failed ? 1 : 0);
