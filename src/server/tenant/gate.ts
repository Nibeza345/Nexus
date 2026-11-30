import "server-only";

import { slugProblem } from "@/features/organizations/slug";
import { auth } from "@/server/auth";

import { loadTenantContext } from "./context";

export type TenantGateDecision = "member" | "signed_out" | "not_found";

/**
 * Decides, before anything is rendered, how a request for an organization
 * address must be answered. Used by the proxy only.
 *
 * Why this exists: with Cache Components the response starts (status 200)
 * before a page's own checks run, so `notFound()` inside a layout or page can
 * show the not-found screen but cannot make the status 404. The status has
 * to be decided here, in front of rendering.
 *
 * It asks the same two questions as `requireTenant`, of the same sources: is
 * there a valid session (Better Auth, against the database), and is that
 * user an ACTIVE member of a live organization with this slug
 * (`loadTenantContext`). Nothing is cached and nothing from the request is
 * trusted beyond the session cookie it carries.
 *
 * "not_found" is the single answer for: no such organization, a deleted one,
 * not a member, suspended, removed, or a string that could not be a slug.
 * The caller cannot tell these apart, and neither can the visitor.
 *
 * This does not replace `requireTenant`. Pages and Server Actions still
 * perform their own check and obtain their own TenantContext; this gate only
 * makes the HTTP status truthful.
 */
export async function tenantGate(headers: Headers, slug: string): Promise<TenantGateDecision> {
  const session = await auth().api.getSession({ headers });
  // Signed out comes first, so a visitor without a session learns nothing
  // about which addresses exist: every one of them leads to sign-in.
  if (!session) return "signed_out";

  if (slugProblem(slug) !== null) return "not_found";
  return (await loadTenantContext(session.user.id, slug)) ? "member" : "not_found";
}
