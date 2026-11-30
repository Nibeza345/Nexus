import { connection } from "next/server";

import { checkDatabase } from "@/server/db/health";

/**
 * Liveness/readiness probe for load balancers, Docker and CI.
 * 200 when the app can reach its database, 503 otherwise.
 */
export async function GET(): Promise<Response> {
  // With Cache Components, GET handlers are prerendered unless they wait for
  // a real request. A health check must never be served from a build.
  await connection();

  const database = await checkDatabase();
  const body = {
    status: database.ok ? "ok" : "degraded",
    database: database.ok ? "up" : "down",
    ...(database.ok ? { latencyMs: database.latencyMs } : {}),
  };

  return Response.json(body, {
    status: database.ok ? 200 : 503,
    headers: { "Cache-Control": "no-store" },
  });
}
