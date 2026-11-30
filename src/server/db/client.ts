import "server-only";

import { PrismaPg } from "@prisma/adapter-pg";

import { PrismaClient } from "@/generated/prisma/client";
import { getServerEnv } from "@/lib/env";

/**
 * Single PrismaClient per process.
 *
 * In development, module reloads would otherwise create a new client (and a
 * new connection pool) on every edit, so the instance is parked on
 * `globalThis`. In production the module is evaluated once.
 */
const globalForDb = globalThis as typeof globalThis & {
  __nexusPrisma?: PrismaClient;
};

function createClient(): PrismaClient {
  const env = getServerEnv();
  const adapter = new PrismaPg({ connectionString: env.DATABASE_URL });
  return new PrismaClient({
    adapter,
    log: env.NODE_ENV === "development" ? ["warn", "error"] : ["error"],
  });
}

/**
 * Database handle. A function rather than a constant so that importing this
 * module never requires DATABASE_URL (important for `next build`).
 *
 * From Phase 2 on, feature code does not call this directly: it goes through
 * tenant-scoped repositories in `src/server`.
 */
export function db(): PrismaClient {
  globalForDb.__nexusPrisma ??= createClient();
  return globalForDb.__nexusPrisma;
}
