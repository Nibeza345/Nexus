import { existsSync } from "node:fs";
import { loadEnvFile } from "node:process";

const TEST_SUFFIX = "_test";

/**
 * Connection string for the integration-test database.
 *
 * Derived from DATABASE_URL by appending `_test` to the database name
 * (`nexus` -> `nexus_test`), or taken from TEST_DATABASE_URL when set.
 * Idempotent: a URL that already points at a `_test` database is returned
 * unchanged, so it is safe to call after DATABASE_URL has been redirected.
 *
 * The suffix is enforced. Integration tests drop and recreate their
 * database, so they must never be able to resolve the development one.
 */
export function resolveTestDatabaseUrl(): string {
  if (!process.env.DATABASE_URL && existsSync(".env")) {
    loadEnvFile(".env");
  }

  const source = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
  if (!source) {
    throw new Error(
      "Integration tests need DATABASE_URL (or TEST_DATABASE_URL). See .env.example.",
    );
  }

  const url = new URL(source);
  const name = databaseNameOf(url);
  if (process.env.TEST_DATABASE_URL) {
    if (!name.endsWith(TEST_SUFFIX)) {
      throw new Error(
        `TEST_DATABASE_URL must name a database ending in "${TEST_SUFFIX}", got "${name}".`,
      );
    }
    return url.toString();
  }

  if (!name.endsWith(TEST_SUFFIX)) {
    url.pathname = `/${name}${TEST_SUFFIX}`;
  }
  return url.toString();
}

/** Same server and credentials, but the `postgres` maintenance database. */
export function maintenanceUrlFor(databaseUrl: string): string {
  const url = new URL(databaseUrl);
  url.pathname = "/postgres";
  url.search = "";
  return url.toString();
}

export function databaseNameOf(url: URL | string): string {
  const parsed = typeof url === "string" ? new URL(url) : url;
  const name = decodeURIComponent(parsed.pathname.replace(/^\//, ""));
  if (!/^[a-z0-9_]+$/.test(name)) {
    // The name is interpolated into DROP/CREATE DATABASE, which cannot be
    // parameterised, so it is restricted to a safe alphabet.
    throw new Error(`Unsupported database name "${name}".`);
  }
  return name;
}
