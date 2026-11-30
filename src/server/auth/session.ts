import "server-only";

import { cache } from "react";
import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { forbidden } from "@/server/errors";

import { isFreshSession } from "./freshness";
import { auth } from "./index";

export const SIGN_IN_PATH = "/sign-in";
/** Where a signed-in user lands: their organizations. */
export const SIGNED_IN_HOME = "/organizations";
export const ACCOUNT_PATH = "/account";

export interface SessionUser {
  id: string;
  name: string;
  email: string;
  emailVerified: boolean;
  image: string | null;
}

/** The current session, without its bearer token. */
export interface CurrentSession {
  sessionId: string;
  expiresAt: Date;
  createdAt: Date;
  user: SessionUser;
}

/** A session as shown in "your devices". Never carries the token. */
export interface DeviceSession {
  id: string;
  current: boolean;
  ipAddress: string | null;
  userAgent: string | null;
  createdAt: Date;
  expiresAt: Date;
}

/**
 * The signed-in user for this request, or null.
 *
 * Checks the database on every request (no cookie cache), so a revoked or
 * expired session is rejected immediately. Memoised per request with React's
 * `cache`, never across requests.
 *
 * It reads request headers, so under Cache Components any component that
 * calls it must render inside a <Suspense> boundary.
 */
export const getSession = cache(async (): Promise<CurrentSession | null> => {
  // Await the request first. During a build-time prerender this suspends
  // here, before `auth()` would validate runtime configuration that a build
  // does not have.
  const requestHeaders = await headers();
  const result = await auth().api.getSession({ headers: requestHeaders });
  if (!result) return null;

  // Copy field by field: the library object also holds the session token.
  return {
    sessionId: result.session.id,
    expiresAt: result.session.expiresAt,
    createdAt: result.session.createdAt,
    user: {
      id: result.user.id,
      name: result.user.name,
      email: result.user.email,
      emailVerified: result.user.emailVerified,
      image: result.user.image ?? null,
    },
  };
});

/** Path of the sign-in page that returns to `next` afterwards. */
export function signInPath(next?: string): string {
  return next ? `${SIGN_IN_PATH}?next=${encodeURIComponent(next)}` : SIGN_IN_PATH;
}

/**
 * The session, or a redirect to sign-in. This is the authoritative check for
 * protected pages and actions; the proxy's cookie test is only a shortcut.
 */
export async function requireSession(next?: string): Promise<CurrentSession> {
  const session = await getSession();
  if (!session) redirect(signInPath(next));
  return session;
}

/**
 * The session, if the user signed in recently enough for a destructive
 * action. Otherwise throws a DomainError asking them to sign in again.
 */
export async function requireFreshSession(next?: string): Promise<CurrentSession> {
  const session = await requireSession(next);
  if (!isFreshSession(session.createdAt)) throw forbidden("reauthentication_required");
  return session;
}

/** For sign-in and sign-up pages: a signed-in user has no business there. */
export async function redirectIfSignedIn(): Promise<void> {
  if (await getSession()) redirect(SIGNED_IN_HOME);
}

/** The signed-in user's sessions, newest first, without tokens. */
export async function listDeviceSessions(): Promise<DeviceSession[]> {
  const current = await requireSession();
  const sessions = await auth().api.listSessions({ headers: await headers() });

  return sessions
    .map((session) => ({
      id: session.id,
      current: session.id === current.sessionId,
      ipAddress: session.ipAddress ?? null,
      userAgent: session.userAgent ?? null,
      createdAt: session.createdAt,
      expiresAt: session.expiresAt,
    }))
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
}

/**
 * Resolves one of the signed-in user's own sessions to its token so it can
 * be revoked. The browser only ever sees and sends the session id; a user
 * cannot name a session that is not theirs because the lookup is limited to
 * their own list.
 */
export async function findOwnSessionToken(sessionId: string): Promise<string | null> {
  await requireSession();
  const sessions = await auth().api.listSessions({ headers: await headers() });
  return sessions.find((session) => session.id === sessionId)?.token ?? null;
}
