import { NextResponse, type NextRequest } from "next/server";

import { tenantGate } from "@/server/tenant/gate";

/**
 * Runs in front of every page request (Node.js runtime), before rendering.
 *
 * 1. Signed-out visitors: a request with no session cookie cannot be signed
 *    in, so it is sent to sign-in at once. Everything is treated as
 *    protected except the routes in PUBLIC_PATHS, so an unknown address
 *    behaves exactly like an organization the visitor cannot see.
 *
 * 2. Organization addresses (`/<slug>/...`): the session and the membership
 *    are verified against the database here, so that a signed-in user who is
 *    not an active member receives a real HTTP 404. Once rendering starts
 *    the status is already 200 and can no longer be changed (see
 *    `tenantGate`). An organization that does not exist takes the very same
 *    branch, so the two responses are identical.
 *
 * Neither step is the security boundary on its own account. Every protected
 * page and Server Action still verifies the session and the membership
 * itself (`requireSession`, `requireTenant`) and would refuse without this
 * file; step 2 exists to make the status code truthful.
 */
const SESSION_COOKIES = ["nexus.session_token", "__Secure-nexus.session_token"];

const PUBLIC_PATHS = new Set([
  "/",
  "/sign-in",
  "/sign-up",
  "/verify-email",
  "/forgot-password",
  "/reset-password",
  // Invitation links are opened by people who may not have an account yet.
  "/invite",
  "/design-system",
]);

/**
 * Signed-in sections that are not organizations. Every other first path
 * segment is an organization address. A route added to `src/app` without
 * being listed here would answer 404: a loud failure, not a leak.
 */
const APP_SECTIONS = new Set(["organizations", "account"]);

/**
 * Where a refused organization request is sent: a path no route matches, so
 * Next.js renders the application's not-found page with a 404 status.
 */
const NOT_FOUND_PATH = "/_/not-found";

/** A public page, or anything beneath one (which is simply a 404). */
function isPublic(pathname: string): boolean {
  if (PUBLIC_PATHS.has(pathname)) return true;
  for (const path of PUBLIC_PATHS) {
    if (path !== "/" && pathname.startsWith(`${path}/`)) return true;
  }
  return false;
}

function toSignIn(request: NextRequest): NextResponse {
  const { pathname, search } = request.nextUrl;
  const signIn = new URL("/sign-in", request.url);
  signIn.searchParams.set("next", `${pathname}${search}`);
  return NextResponse.redirect(signIn);
}

export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  if (isPublic(pathname)) return NextResponse.next();
  if (!SESSION_COOKIES.some((name) => request.cookies.has(name))) return toSignIn(request);

  const section = pathname.split("/")[1] ?? "";
  if (APP_SECTIONS.has(section)) return NextResponse.next();

  // The segment is only a lookup key. Whether this user may have the
  // organization it names is decided from the session and the database.
  let slug: string;
  try {
    slug = decodeURIComponent(section);
  } catch {
    slug = "";
  }
  const decision = await tenantGate(request.headers, slug);
  if (decision === "member") return NextResponse.next();
  if (decision === "signed_out") return toSignIn(request);
  return NextResponse.rewrite(new URL(NOT_FOUND_PATH, request.url), { status: 404 });
}

export const config = {
  // Pages only: not the API, not Next.js internals, not files with an extension.
  matcher: ["/((?!api/|_next/|.*\\.[\\w]+$).*)"],
};
