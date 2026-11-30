import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";

import pg from "pg";

import {
  databaseNameOf,
  maintenanceUrlFor,
  resolveTestDatabaseUrl,
} from "./test-database";

/**
 * Runs once before the integration project.
 *
 * Drops and recreates the test database, then applies the real migrations
 * with `prisma migrate deploy`: the same command CI and production use. Every
 * run therefore proves the migrations build a database from nothing.
 */
export default async function setup(): Promise<void> {
  const testUrl = resolveTestDatabaseUrl();
  const name = databaseNameOf(testUrl);
  if (!name.endsWith("_test")) {
    throw new Error(`Refusing to recreate non-test database "${name}".`);
  }

  const admin = new pg.Client({ connectionString: maintenanceUrlFor(testUrl) });
  await admin.connect();
  try {
    await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
    await admin.query(`CREATE DATABASE "${name}"`);
  } finally {
    await admin.end();
  }

  const output = runPrisma(["migrate", "deploy"], testUrl);
  if (!output.includes(`"${name}"`)) {
    throw new Error(
      `prisma migrate deploy did not target "${name}". Output:\n${output}`,
    );
  }
}

/** Runs the Prisma CLI against the given database and returns its output. */
export function runPrisma(args: string[], databaseUrl: string): string {
  const cli = createRequire(import.meta.url).resolve("prisma/build/index.js");
  return execFileSync(process.execPath, [cli, ...args], {
    env: { ...process.env, DATABASE_URL: databaseUrl },
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}
