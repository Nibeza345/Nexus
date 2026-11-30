import "server-only";

import { db } from "./client";

export type DatabaseHealth =
  | { ok: true; latencyMs: number }
  | { ok: false };

/**
 * Round-trips a trivial query. Failure details are logged on the server and
 * deliberately not returned, since callers expose this result publicly.
 */
export async function checkDatabase(): Promise<DatabaseHealth> {
  const startedAt = performance.now();
  try {
    await db().$queryRaw`SELECT 1`;
    return { ok: true, latencyMs: Math.round(performance.now() - startedAt) };
  } catch (error) {
    console.error("[health] database check failed", error);
    return { ok: false };
  }
}
