// Drops, recreates and migrates the end-to-end database.
// Run by Playwright's webServer command before the app starts.
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";

import pg from "pg";

import { e2eDatabaseUrl } from "./environment.mjs";

const url = new URL(e2eDatabaseUrl());
const name = url.pathname.slice(1);
if (!name.endsWith("_e2e")) throw new Error(`Refusing to recreate "${name}".`);

const maintenance = new URL(url);
maintenance.pathname = "/postgres";
maintenance.search = "";

const admin = new pg.Client({ connectionString: maintenance.toString() });
await admin.connect();
try {
  await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
  await admin.query(`CREATE DATABASE "${name}"`);
} finally {
  await admin.end();
}

const cli = createRequire(import.meta.url).resolve("prisma/build/index.js");
execFileSync(process.execPath, [cli, "migrate", "deploy"], {
  env: { ...process.env, DATABASE_URL: url.toString() },
  stdio: "inherit",
});
console.log(`[e2e] database "${name}" is ready`);
