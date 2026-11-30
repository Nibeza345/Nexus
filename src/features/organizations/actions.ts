"use server";

import { redirect, unstable_rethrow } from "next/navigation";

import { fieldErrorsOf, type FormState } from "@/lib/form-state";
import { requireFreshSession, requireSession } from "@/server/auth/session";
import { DomainError, rateLimited } from "@/server/errors";
import {
  changeMemberRole,
  leaveOrganization,
  reactivateMember,
  removeMember,
  suspendMember,
  transferOwnership,
} from "@/server/organizations/members";
import {
  createOrganization,
  deleteOrganization,
  updateOrganizationSettings,
} from "@/server/organizations/organizations";
import { ORGANIZATION_CREATION_ACTION, ORGANIZATION_CREATION_PER_IP } from "@/server/organizations/limits";
import { consumeRateLimit, rateLimitKey } from "@/server/security/rate-limit";
import { requestClientIp } from "@/server/security/request-ip";
import type { TenantContext } from "@/server/tenant/context";
import { requireTenant } from "@/server/tenant/require-tenant";

import { failureState } from "./messages";
import { withNotice, type OrganizationNotice } from "./notices";
import {
  changeRoleSchema,
  createOrganizationSchema,
  deleteOrganizationSchema,
  memberActionSchema,
  organizationSettingsSchema,
  slugMessages,
} from "./schemas";

/**
 * Organization Server Actions.
 *
 * Every tenant action follows the same order:
 *   1. `requireTenant(slug)`: the session and an active membership, read
 *      from the database. The slug in the form is only a lookup key; a slug
 *      the user does not belong to ends in the not-found page.
 *   2. Zod validation of the input.
 *   3. The service, which re-reads the actor's role under a lock and decides.
 *   4. On success a redirect with a notice key; on failure a message from a
 *      closed list.
 * Member ids from the form are resolved inside the caller's organization
 * only. No organization id is ever taken from the request.
 */

const ORGANIZATIONS_PATH = "/organizations";

const text = (form: FormData, name: string): string => {
  const value = form.get(name);
  return typeof value === "string" ? value : "";
};

/**
 * Runs a tenant-scoped operation and converts its outcome. `redirect` is
 * called outside the try block because it works by throwing.
 */
async function tenantAction(
  form: FormData,
  operation: string,
  run: (context: TenantContext) => Promise<{ redirectTo: string } | FormState>,
): Promise<FormState> {
  const slug = text(form, "orgSlug");
  const context = await requireTenant(slug);

  let outcome: { redirectTo: string } | FormState;
  try {
    outcome = await run(context);
  } catch (error) {
    // Redirects and not-found are thrown by the framework: let them through.
    unstable_rethrow(error);
    return failureState(error, operation);
  }
  if ("redirectTo" in outcome) redirect(outcome.redirectTo);
  return outcome;
}

const done = (path: string, notice: OrganizationNotice) => ({ redirectTo: withNotice(path, notice) });

export async function createOrganizationAction(_previous: FormState, form: FormData): Promise<FormState> {
  const session = await requireSession("/organizations/new");

  const values = { name: text(form, "name"), slug: text(form, "slug") };
  const parsed = createOrganizationSchema.safeParse(values);
  if (!parsed.success) {
    return { status: "error", fieldErrors: fieldErrorsOf(parsed.error), values };
  }

  let slug: string;
  try {
    // Per-address limit on attempts, counted whether or not they succeed.
    const limit = await consumeRateLimit(
      rateLimitKey(await requestClientIp(), ORGANIZATION_CREATION_ACTION),
      ORGANIZATION_CREATION_PER_IP,
    );
    if (!limit.allowed) throw rateLimited();

    // The owner is the signed-in user, taken from the session. The per-user
    // limit is enforced inside this call.
    ({ slug } = await createOrganization(session.user.id, parsed.data));
  } catch (error) {
    unstable_rethrow(error);
    if (error instanceof DomainError && error.reason === "slug_taken") {
      return { status: "error", fieldErrors: { slug: slugMessages.slug_taken }, values };
    }
    return { ...failureState(error, "createOrganization"), values };
  }
  redirect(withNotice(`/${slug}`, "created"));
}

export async function updateOrganizationSettingsAction(_previous: FormState, form: FormData): Promise<FormState> {
  return tenantAction(form, "updateOrganizationSettings", async (context) => {
    const values = {
      name: text(form, "name"),
      brandColor: text(form, "brandColor"),
      currency: text(form, "currency"),
      timezone: text(form, "timezone"),
    };
    const parsed = organizationSettingsSchema.safeParse(values);
    if (!parsed.success) {
      return { status: "error", fieldErrors: fieldErrorsOf(parsed.error), values };
    }
    await updateOrganizationSettings(context, parsed.data);
    return done(`/${context.organization.slug}/settings`, "settings-saved");
  });
}

export async function deleteOrganizationAction(_previous: FormState, form: FormData): Promise<FormState> {
  return tenantAction(form, "deleteOrganization", async (context) => {
    await requireFreshSession(`/${context.organization.slug}/settings`);
    const parsed = deleteOrganizationSchema.safeParse({ confirmation: text(form, "confirmation") });
    if (!parsed.success) return failureState(new DomainError("conflict", "confirmation_mismatch"), "deleteOrganization");

    await deleteOrganization(context, parsed.data.confirmation.trim());
    return done(ORGANIZATIONS_PATH, "organization-deleted");
  });
}

export async function changeMemberRoleAction(_previous: FormState, form: FormData): Promise<FormState> {
  return tenantAction(form, "changeMemberRole", async (context) => {
    const parsed = changeRoleSchema.safeParse({ memberId: text(form, "memberId"), role: text(form, "role") });
    if (!parsed.success) return failureState(new DomainError("invalid", "invalid_input"), "changeMemberRole");

    await changeMemberRole(context, parsed.data.memberId, parsed.data.role);
    return done(`/${context.organization.slug}/members`, "role-changed");
  });
}

/** Shared shape of the three actions that take only a member id. */
function memberAction(
  operation: string,
  perform: (context: TenantContext, memberId: string) => Promise<void>,
  notice: OrganizationNotice,
) {
  return (form: FormData) =>
    tenantAction(form, operation, async (context) => {
      const parsed = memberActionSchema.safeParse({ memberId: text(form, "memberId") });
      if (!parsed.success) return failureState(new DomainError("invalid", "invalid_input"), operation);

      await perform(context, parsed.data.memberId);
      return done(`/${context.organization.slug}/members`, notice);
    });
}

export async function suspendMemberAction(_previous: FormState, form: FormData): Promise<FormState> {
  return memberAction("suspendMember", suspendMember, "member-suspended")(form);
}

export async function reactivateMemberAction(_previous: FormState, form: FormData): Promise<FormState> {
  return memberAction("reactivateMember", reactivateMember, "member-reactivated")(form);
}

export async function removeMemberAction(_previous: FormState, form: FormData): Promise<FormState> {
  return memberAction("removeMember", removeMember, "member-removed")(form);
}

export async function leaveOrganizationAction(_previous: FormState, form: FormData): Promise<FormState> {
  return tenantAction(form, "leaveOrganization", async (context) => {
    await leaveOrganization(context);
    return done(ORGANIZATIONS_PATH, "left");
  });
}

export async function transferOwnershipAction(_previous: FormState, form: FormData): Promise<FormState> {
  return tenantAction(form, "transferOwnership", async (context) => {
    await requireFreshSession(`/${context.organization.slug}/settings`);
    const parsed = memberActionSchema.safeParse({ memberId: text(form, "memberId") });
    if (!parsed.success) return failureState(new DomainError("invalid", "invalid_input"), "transferOwnership");

    await transferOwnership(context, parsed.data.memberId);
    return done(`/${context.organization.slug}/settings`, "ownership-transferred");
  });
}
