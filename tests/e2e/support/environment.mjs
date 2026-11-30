// Shared by playwright.config.ts and prepare-database.mjs. Plain JavaScript
// so `node` can run it directly before the application is built.
import { existsSync } from "node:fs";
import { loadEnvFile } from "node:process";

if (!process.env.DATABASE_URL && existsSync(".env")) loadEnvFile(".env");

const SUFFIX = "_e2e";

/**
 * End-to-end tests get their own database, `<name>_e2e`, rebuilt for every
 * run. They never touch the development database or the integration one.
 */
export function e2eDatabaseUrl() {
  const source = process.env.DATABASE_URL;
  if (!source) throw new Error("End-to-end tests need DATABASE_URL. See .env.example.");
  const url = new URL(source);
  const name = decodeURIComponent(url.pathname.replace(/^\//, "")).replace(/(_e2e|_test)$/, "");
  if (!/^[a-z0-9_]+$/.test(name)) throw new Error(`Unsupported database name "${name}".`);
  url.pathname = `/${name}${SUFFIX}`;
  return url.toString();
}

export const E2E_PORT = Number(process.env.E2E_PORT ?? 3100);
export const E2E_BASE_URL = `http://localhost:${E2E_PORT}`;
export const MAILPIT_URL = process.env.MAILPIT_URL ?? "http://localhost:8026";

/**
 * Environment for the application under test: a production build, served
 * locally, talking to the e2e database and the Mailpit container.
 */
export function e2eServerEnv() {
  return {
    NODE_ENV: "production",
    APP_URL: E2E_BASE_URL,
    DATABASE_URL: e2eDatabaseUrl(),
    // Test-only value. The .env placeholder is refused in production mode.
    AUTH_SECRET: "e2e-only-secret-not-for-real-use-0123456789abcdef",
    SMTP_HOST: "localhost",
    SMTP_PORT: "1026",
    EMAIL_FROM: "NEXUS <no-reply@nexus.localhost>",
    // No trusted proxies: Next.js passes a client-sent X-Forwarded-For
    // through unchanged, so each test presents its own address and gets its
    // own rate-limit bucket. (That same behaviour is why a real deployment
    // must sit behind a proxy that controls the header.)
  };
}
