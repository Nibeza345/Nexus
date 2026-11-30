import { NextResponse, type NextRequest } from "next/server";

import { classifyPath } from "@/config/routes";
import { tenantGate } from "@/server/tenant/gate";

/**
 * Runs in front of every page request (Node.js runtime), before rendering.
 * What it does depends only on the path's class, from `src/config/routes.ts`:
 *
 * - public: passed through.
 * - authenticated: a request with no session cookie cannot be signed in, so
 *   it is sent to sign-in at once. With a cookie it is passed through, and
 *   the page verifies the session itself (`requireSession`). Organization
 *   membership plays no part.
 * - tenant (`/<slug>/...`, and every path nobody classified): the session
 *   and the membership are verified against the database here, so that a
 *   signed-in user who is not an active member receives a real HTTP 404.
 *   Once rendering starts the status is already 200 and can no longer be
 *   changed (see `tenantGate`). An organization that does not exist takes
 *   the very same branch, so the two responses are identical. The same
 *   check covers a project or task named in the path: one the user may not
 *   see, in this organization or any other, is a 404 too.
 *
 * None of this is the security boundary on its own account. Every protected
 * page and Server Action still verifies the session and the membership
 * itself (`requireSession`, `requireTenant`) and would refuse without this
 * file; the tenant branch exists to make the status code truthful.
 */
const SESSION_COOKIES = ["nexus.session_token", "__Secure-nexus.session_token"];

/**
 * Where a refused organization request is sent: a path no route matches, so
 * Next.js renders the application's not-found page with a 404 status.
 */
const NOT_FOUND_PATH = "/_/not-found";

function toSignIn(request: NextRequest): NextResponse {
  const { pathname, search } = request.nextUrl;
  const signIn = new URL("/sign-in", request.url);
  signIn.searchParams.set("next", `${pathname}${search}`);
  return NextResponse.redirect(signIn);
}

/**
 * The 404 for a refused organization, project or task.
 *
 * A page read (GET, HEAD) is rewritten to a path no route matches, so the
 * visitor gets the application's not-found page. Anything else is a Server
 * Action or a form post aimed at something the user may not see: it is
 * answered here, with an empty 404, and never reaches the application. (A
 * rewrite would make the framework look for the action on the not-found
 * route and answer 409 when it is not there.)
 */
function notFoundResponse(request: NextRequest): NextResponse {
  if (request.method === "GET" || request.method === "HEAD") {
    return NextResponse.rewrite(new URL(NOT_FOUND_PATH, request.url), { status: 404 });
  }
  return new NextResponse(null, { status: 404 });
}

export async function proxy(request: NextRequest) {
  const route = classifyPath(request.nextUrl.pathname);
  if (route.access === "public" || route.access === "unproxied") return NextResponse.next();

  if (!SESSION_COOKIES.some((name) => request.cookies.has(name))) return toSignIn(request);
  if (route.access === "authenticated") return NextResponse.next();

  // The slug is only a lookup key. Whether this user may have the
  // organization it names is decided from the session and the database.
  const decision = await tenantGate(request.headers, route.slug, route.rest);
  if (decision === "member") return NextResponse.next();
  if (decision === "signed_out") return toSignIn(request);
  return notFoundResponse(request);
}

export const config = {
  // Pages only: not the API, not Next.js internals, not files with an extension.
  matcher: ["/((?!api/|_next/|.*\\.[\\w]+$).*)"],
};
