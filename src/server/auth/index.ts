import "server-only";

import { betterAuth } from "better-auth";

import { getServerEnv } from "@/lib/env";
import { db } from "@/server/db/client";
import { mailer } from "@/server/email";

import { createAuthHandler, type AuthHandler } from "./handler";
import { createAuthOptions } from "./options";

function createAuth() {
  const env = getServerEnv();
  return betterAuth(
    createAuthOptions({
      prisma: db(),
      mailer: mailer(),
      appUrl: env.APP_URL,
      secret: env.AUTH_SECRET,
    }),
  );
}

type Auth = ReturnType<typeof createAuth>;

const globalForAuth = globalThis as typeof globalThis & {
  __nexusAuth?: Auth;
  __nexusAuthHandler?: AuthHandler;
};

/**
 * The application's Better Auth instance. Created on first use, so importing
 * this module needs no environment (important for `next build`), and parked
 * on `globalThis` so development reloads do not create a new one per edit.
 *
 * Application code should rarely need this directly: read the session with
 * `getSession()` / `requireSession()` and perform auth actions through
 * `dispatchAuth()`, which applies rate limiting and origin checks.
 */
export function auth(): Auth {
  globalForAuth.__nexusAuth ??= createAuth();
  return globalForAuth.__nexusAuth;
}

/**
 * Better Auth's HTTP handler behind NEXUS's client-address attribution.
 * Use this, never `auth().handler`, for anything that is an HTTP request.
 */
export function authHandler(): AuthHandler {
  if (!globalForAuth.__nexusAuthHandler) {
    const env = getServerEnv();
    globalForAuth.__nexusAuthHandler = createAuthHandler(auth(), {
      header: env.AUTH_IP_HEADER,
      trustedProxies: env.AUTH_TRUSTED_PROXIES,
      proxySecret: env.AUTH_PROXY_SECRET,
    });
  }
  return globalForAuth.__nexusAuthHandler;
}
