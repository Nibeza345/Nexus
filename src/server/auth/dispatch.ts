import "server-only";

import { cookies, headers } from "next/headers";

import { getServerEnv } from "@/lib/env";

import { PROXY_SECRET_HEADER } from "./client-ip";
import { toAuthError, type AuthError } from "./errors";
import { auth, authHandler } from "./index";
import { AUTH_BASE_PATH } from "./options";
import { parseSetCookie } from "./set-cookie";
import { logServerError } from "@/lib/error-report";

export type AuthResult =
  | { ok: true; data: unknown; sessionStarted: boolean }
  | { ok: false; error: AuthError };

/** The auth endpoints application code is allowed to call. */
export type AuthEndpoint =
  | "/sign-up/email"
  | "/sign-in/email"
  | "/sign-out"
  | "/send-verification-email"
  | "/request-password-reset"
  | "/reset-password"
  | "/change-password"
  | "/update-user"
  | "/revoke-session"
  | "/revoke-other-sessions";

/**
 * Performs an authentication request from a Server Action.
 *
 * It goes through Better Auth's HTTP handler in-process, not `auth.api`,
 * because the handler is where rate limiting, origin validation and the
 * request hooks run. A direct API call would skip all three, so a Server
 * Action would be an unthrottled way to guess passwords.
 *
 * The result is narrowed before it is returned: a closed error code or the
 * parsed body. Raw responses, library messages and cookies never reach the
 * caller.
 */
export async function dispatchAuth(
  endpoint: AuthEndpoint,
  request: { method: "POST"; body: Record<string, unknown> },
): Promise<AuthResult> {
  const outgoing = await forwardedHeaders();
  outgoing.set("content-type", "application/json");
  const url = new URL(`${AUTH_BASE_PATH}${endpoint}`, getServerEnv().APP_URL);

  return settle(endpoint, () =>
    authHandler()(
      new Request(url, { method: "POST", headers: outgoing, body: JSON.stringify(request.body) }),
    ),
  );
}

/**
 * Confirms an email-verification token and, on first use, starts a session.
 *
 * This is the one auth operation that does not go through the HTTP handler:
 * its route is disabled there, because it is a GET with side effects that a
 * mail scanner could trigger. It is only ever called from the confirmation
 * page's Server Action, i.e. after a person pressed the button.
 *
 * No rate limit applies. None is needed: the token is an HMAC-signed JWT, an
 * invalid one is rejected by a signature check before any database access,
 * and a valid one cannot be guessed.
 */
export async function confirmEmailToken(token: string): Promise<AuthResult> {
  const outgoing = authHandler().attribute(await forwardedHeaders());

  return settle("/verify-email", () =>
    auth().api.verifyEmail({ query: { token }, headers: outgoing, asResponse: true }),
  );
}

/**
 * Headers for an in-process auth request, taken from the real request.
 * Only what auth needs is copied: the session cookie, the user agent, and
 * the two headers the client-address resolution reads.
 */
async function forwardedHeaders(): Promise<Headers> {
  const incoming = await headers();
  const env = getServerEnv();

  // The caller is this application: Next.js has already checked the Server
  // Action's Origin against the host before this code runs.
  const outgoing = new Headers({ origin: env.APP_URL, accept: "application/json" });
  for (const name of ["cookie", "user-agent", env.AUTH_IP_HEADER, PROXY_SECRET_HEADER]) {
    const value = incoming.get(name);
    if (value) outgoing.set(name, value);
  }
  return outgoing;
}

async function settle(endpoint: string, run: () => Promise<Response>): Promise<AuthResult> {
  let response: Response;
  try {
    response = await run();
  } catch (error) {
    // The request can contain a password: the log gets the error's class,
    // code and origin, never its message.
    logServerError("auth", { endpoint }, error);
    return { ok: false, error: "unknown" };
  }

  const sessionStarted = await applyCookies(response);
  const payload = await readJson(response);

  if (response.status >= 200 && response.status < 300) {
    return { ok: true, data: payload, sessionStarted };
  }
  if (response.status >= 500) {
    console.error("[auth] server error", { endpoint, status: response.status });
  }
  const code = isRecord(payload) ? payload.code : undefined;
  return { ok: false, error: toAuthError(response.status, code) };
}

/**
 * Copies the handler's Set-Cookie headers onto the real response.
 * Returns true when a non-empty session cookie was set.
 */
async function applyCookies(response: Response): Promise<boolean> {
  const setCookies = response.headers.getSetCookie();
  if (setCookies.length === 0) return false;

  const store = await cookies();
  let sessionStarted = false;
  for (const header of setCookies) {
    const cookie = parseSetCookie(header);
    if (!cookie) continue;
    const { name, value, ...attributes } = cookie;
    store.set(name, value, attributes);
    if (name.endsWith(".session_token") && value !== "" && attributes.maxAge !== 0) {
      sessionStarted = true;
    }
  }
  return sessionStarted;
}

async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
