import "server-only";

import { cache } from "react";
import { notFound, redirect } from "next/navigation";

import { getSession, signInPath } from "@/server/auth/session";

import { loadTenantContext, type TenantContext } from "./context";

type Resolution =
  | { kind: "unauthenticated" }
  | { kind: "not_a_member" }
  | { kind: "member"; context: TenantContext };

/** Session + membership for a slug, resolved once per request. */
const resolve = cache(async (slug: string): Promise<Resolution> => {
  const session = await getSession();
  if (!session) return { kind: "unauthenticated" };

  const context = await loadTenantContext(session.user.id, slug);
  return context ? { kind: "member", context } : { kind: "not_a_member" };
});

/**
 * The tenant context for the organization in the URL, for use in pages,
 * layouts and Server Actions.
 *
 * - Not signed in: redirects to sign-in.
 * - Signed in but not an active member, or no such organization: renders the
 *   not-found page. The two cases are indistinguishable.
 *
 * The user comes from the session and the membership from PostgreSQL, on
 * every request. The slug is whatever the client asked for; this function is
 * what decides whether they may have it.
 *
 * It reads the session, so under Cache Components a component that calls it
 * must render inside <Suspense>.
 */
export async function requireTenant(slug: string, returnTo?: string): Promise<TenantContext> {
  const resolution = await resolve(slug);
  if (resolution.kind === "unauthenticated") redirect(signInPath(returnTo ?? `/${slug}`));
  if (resolution.kind === "not_a_member") notFound();
  return resolution.context;
}
