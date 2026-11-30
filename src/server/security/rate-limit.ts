import "server-only";

import { db } from "@/server/db/client";

export interface RateLimitRule {
  /** Window length in seconds. */
  window: number;
  /** Requests allowed per window. */
  max: number;
}

export interface RateLimitDecision {
  allowed: boolean;
  /** Seconds until the window ends. 0 when allowed. */
  retryAfterSeconds: number;
}

/**
 * Counts one request against a key and says whether it is within the limit.
 *
 * Uses the same `rate_limits` table as Better Auth's limiter (key, count,
 * last_request), for application actions that do not pass through Better
 * Auth. The whole decision is one INSERT ... ON CONFLICT statement, so it is
 * atomic: any number of concurrent requests for the same key are admitted
 * exactly `max` times, across every application instance.
 *
 * It is a fixed window that starts at the first request: `last_request`
 * holds the window's start and is only moved when a new window begins.
 *
 * Keep `window` at or below the longest window configured for Better Auth
 * (600 seconds). Its limiter prunes rows older than that from this table, so
 * a longer window here could be cut short.
 */
export async function consumeRateLimit(
  key: string,
  rule: RateLimitRule,
  now: number = Date.now(),
): Promise<RateLimitDecision> {
  const windowMs = rule.window * 1000;
  const windowStartLimit = now - windowMs;

  const [row] = await db().$queryRaw<{ count: number; last_request: bigint }[]>`
    INSERT INTO rate_limits (id, key, count, last_request)
    VALUES (gen_random_uuid(), ${key}, 1, ${now}::bigint)
    ON CONFLICT (key) DO UPDATE SET
      count = CASE WHEN rate_limits.last_request <= ${windowStartLimit}::bigint
                   THEN 1 ELSE rate_limits.count + 1 END,
      last_request = CASE WHEN rate_limits.last_request <= ${windowStartLimit}::bigint
                          THEN ${now}::bigint ELSE rate_limits.last_request END
    RETURNING count, last_request`;

  if (!row) throw new Error("Rate limit statement returned no row.");

  if (row.count <= rule.max) return { allowed: true, retryAfterSeconds: 0 };
  const windowEndsAt = Number(row.last_request) + windowMs;
  return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil((windowEndsAt - now) / 1000)) };
}

/**
 * Key for an action attributed to a client address. Requests whose address
 * could not be established share one bucket per action, so an unidentified
 * client can never obtain a fresh allowance.
 */
export function rateLimitKey(clientIp: string | null, action: string): string {
  return `${clientIp ?? "unattributed"}|${action}`;
}
