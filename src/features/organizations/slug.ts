/**
 * Organization slugs: the first path segment of every tenant URL
 * (`/acme/members`). Pure and shared by the form, the validation schema and
 * the server, with the same pattern as the database CHECK constraint.
 */
export const SLUG_MIN_LENGTH = 3;
export const SLUG_MAX_LENGTH = 48;

/** Lowercase letters, digits and hyphens; starts and ends with a letter or digit. */
export const SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{1,46}[a-z0-9]$/;

/**
 * Slugs an organization may not take.
 *
 * Organizations live at the root of the URL space, next to the application's
 * own routes. A static route always wins over `/[orgSlug]`, so an
 * organization named after one would be unreachable. Every top-level route
 * must therefore be listed here; a unit test compares this list with the
 * `src/app` directory and fails when a route is added without reserving it.
 *
 * The second group is not routes today. It is reserved so that future pages
 * and anything that could pass for an official NEXUS address stay available.
 */
export const RESERVED_SLUGS: ReadonlySet<string> = new Set([
  // Application routes (kept in sync with src/app by a test).
  "account",
  "api",
  "design-system",
  "forgot-password",
  "organizations",
  "reset-password",
  "sign-in",
  "sign-up",
  "verify-email",

  // Likely future routes and look-alikes.
  "about",
  "admin",
  "app",
  "assets",
  "auth",
  "billing",
  "blog",
  "dashboard",
  "docs",
  "help",
  "invite",
  "invitations",
  "legal",
  "login",
  "logout",
  "new",
  "nexus",
  "onboarding",
  "pricing",
  "privacy",
  "public",
  "register",
  "security",
  "settings",
  "sign-out",
  "signin",
  "signout",
  "signup",
  "static",
  "status",
  "support",
  "terms",
  "www",
]);

export type SlugProblem = "slug_invalid" | "slug_reserved";

/** Why a slug cannot be used, or null when it can. */
export function slugProblem(slug: string): SlugProblem | null {
  if (!SLUG_PATTERN.test(slug) || slug.includes("--")) return "slug_invalid";
  if (RESERVED_SLUGS.has(slug)) return "slug_reserved";
  return null;
}

/** A URL-safe suggestion derived from an organization's name. */
export function slugify(name: string): string {
  return name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "") // strip accents left by NFKD
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, SLUG_MAX_LENGTH)
    .replace(/-+$/g, "");
}
