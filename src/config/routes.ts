/**
 * The one place that says who may reach each part of the URL space.
 *
 * Organizations live at the root (`/<slug>/...`), next to the application's
 * own routes, so the first path segment decides everything. Each top-level
 * route of the application is listed here with its access class. Whatever is
 * not listed is treated as an organization address.
 *
 * Used by:
 * - `src/proxy.ts`, which enforces the class before rendering;
 * - `RESERVED_SLUGS`, so no organization can take a route's name.
 *
 * A unit test compares this table with the `src/app` directory in both
 * directions. Adding a top-level route without classifying it here fails
 * that test with a message naming the route, instead of the route quietly
 * answering 404 in production.
 *
 * This file is pure (no imports) so the proxy, client code and tests can all
 * use it.
 */

/**
 * - `public`: reachable signed out.
 * - `authenticated`: needs a session, and nothing else. No organization
 *   membership is involved.
 * - `unproxied`: not a page; the proxy's matcher never sees it. Route
 *   handlers there authenticate for themselves.
 */
export type TopLevelAccess = "public" | "authenticated" | "unproxied";

export const TOP_LEVEL_ROUTES = {
  // "" is the home page.
  "": "public",
  "sign-in": "public",
  "sign-up": "public",
  "verify-email": "public",
  "forgot-password": "public",
  "reset-password": "public",
  // Invitation links are opened by people who may not have an account yet.
  invite: "public",
  "design-system": "public",

  organizations: "authenticated",
  account: "authenticated",

  api: "unproxied",
} as const satisfies Record<string, TopLevelAccess>;

export type TopLevelRoute = keyof typeof TOP_LEVEL_ROUTES;

/** Names of the application's own top-level routes (without the home page). */
export const TOP_LEVEL_ROUTE_NAMES: readonly string[] = Object.keys(TOP_LEVEL_ROUTES).filter(
  (name) => name !== "",
);

export type RouteClass =
  | { access: "public" }
  | { access: "authenticated" }
  | { access: "unproxied" }
  /**
   * An organization address. `slug` is only a lookup key, not yet verified.
   * `rest` holds the path segments after it (`/acme/projects/123` gives
   * `["projects", "123"]`), also unverified: they name the resource inside
   * the organization that the request is for.
   */
  | { access: "tenant"; slug: string; rest: readonly string[] };

/**
 * Classifies a request path by its first segment.
 *
 * The default is `tenant`, the strictest class: a path nobody classified
 * needs a session and an active membership of an organization with that
 * name, which for a route's name cannot exist (the names are reserved). So
 * an unknown or forgotten path fails closed: sign-in when signed out, 404
 * when signed in. It can never be served by accident.
 */
export function classifyPath(pathname: string): RouteClass {
  const first = pathname.split("/")[1] ?? "";

  // The home page is exactly "/". A path such as "//organizations" also has
  // an empty first segment and must not be mistaken for it.
  if (first === "") {
    return pathname === "/" ? { access: TOP_LEVEL_ROUTES[""] } : { access: "tenant", slug: "", rest: [] };
  }

  if (Object.hasOwn(TOP_LEVEL_ROUTES, first)) {
    return { access: TOP_LEVEL_ROUTES[first as TopLevelRoute] };
  }

  try {
    const [slug = "", ...rest] = pathname.split("/").slice(1).filter((segment) => segment !== "").map(decodeURIComponent);
    return { access: "tenant", slug, rest };
  } catch {
    // Not valid percent-encoding: no organization, and nothing in one, has such a name.
    return { access: "tenant", slug: "", rest: [] };
  }
}
