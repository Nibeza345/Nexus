import "server-only";

import { SLUG_PATTERN } from "@/features/organizations/slug";
import { db } from "@/server/db/client";
import type { Role } from "@/server/rbac/roles";

/**
 * Tenant context: proof that a specific user is, right now, an active member
 * of a specific organization, together with their current role.
 *
 * Every tenant-scoped operation takes one. The only way to obtain it is
 * `loadTenantContext`, which reads the membership from PostgreSQL. It cannot
 * be assembled from request data: every genuine context is frozen and
 * recorded in a module-private registry that `assertTenantContext` checks.
 * A hand-built look-alike, or a copy of a real context with one field
 * changed, is a different object and is rejected at runtime as well as by
 * the type checker.
 */
declare const VERIFIED: unique symbol;
const genuineContexts = new WeakSet<object>();

export interface TenantContext {
  /** Type-level brand only; there is no such property at runtime. */
  readonly [VERIFIED]: true;
  readonly user: { readonly id: string; readonly name: string; readonly email: string };
  readonly organization: {
    readonly id: string;
    readonly slug: string;
    readonly name: string;
    readonly brandColor: string | null;
    readonly currency: string;
    readonly timezone: string;
  };
  readonly membership: { readonly id: string; readonly joinedAt: Date };
  /** The role at the moment the context was loaded. */
  readonly role: Role;
}

/**
 * Loads the context for a user and an organization slug, or null.
 *
 * One query decides everything, and every reason for failure looks the same
 * to the caller: an organization that does not exist, one that was deleted,
 * one the user never belonged to, and one where they are suspended or
 * removed all return null. Nothing distinguishes "exists but not yours" from
 * "does not exist".
 *
 * The slug is only ever a lookup key. Being able to name an organization
 * grants nothing.
 */
export async function loadTenantContext(
  userId: string,
  slug: string,
): Promise<TenantContext | null> {
  // Rejects anything that cannot be a slug before it reaches the database.
  if (typeof slug !== "string" || !SLUG_PATTERN.test(slug)) return null;

  const membership = await db().organizationMember.findFirst({
    where: {
      userId,
      status: "ACTIVE",
      organization: { slug, deletedAt: null },
    },
    select: {
      id: true,
      role: true,
      joinedAt: true,
      user: { select: { id: true, name: true, email: true } },
      organization: {
        select: { id: true, slug: true, name: true, brandColor: true, currency: true, timezone: true },
      },
    },
  });
  if (!membership) return null;

  const context = Object.freeze({
    user: Object.freeze({ ...membership.user }),
    organization: Object.freeze({ ...membership.organization }),
    membership: Object.freeze({ id: membership.id, joinedAt: membership.joinedAt }),
    role: membership.role,
  }) as TenantContext;
  genuineContexts.add(context);
  return context;
}

/**
 * Throws unless `value` came from `loadTenantContext`. Services call this
 * first, so a context forged with a type assertion cannot reach a query.
 */
export function assertTenantContext(value: unknown): asserts value is TenantContext {
  if (typeof value !== "object" || value === null || !genuineContexts.has(value)) {
    throw new TypeError("A verified TenantContext is required.");
  }
}
