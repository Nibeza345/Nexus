"use server";

import { redirect, unstable_rethrow } from "next/navigation";

import { fieldErrorsOf, type FormState } from "@/lib/form-state";
import { requireSession } from "@/server/auth/session";
import { DomainError, rateLimited } from "@/server/errors";
import { deliverInvitation, INVITATION_PATH, type InvitationDelivery } from "@/server/organizations/invitation-email";
import {
  acceptInvitation,
  declineInvitation,
  inviteMember,
  resendInvitation,
  revokeInvitation,
} from "@/server/organizations/invitations";
import { INVITATION_SENDS_PER_USER, invitationSendKey } from "@/server/organizations/limits";
import { consumeRateLimit } from "@/server/security/rate-limit";
import type { TenantContext } from "@/server/tenant/context";
import { requireTenant } from "@/server/tenant/require-tenant";

import { failureState } from "./messages";
import { withNotice, type OrganizationNotice } from "./notices";
import { invitationActionSchema, inviteMemberSchema } from "./schemas";

/**
 * Invitation Server Actions.
 *
 * Managing invitations follows the same order as every tenant action:
 * `requireTenant` (session and active membership from the database), input
 * validation, then the service, which re-reads the actor's role under the
 * organization lock. The email is sent only after the service has returned,
 * which is after its transaction committed.
 *
 * Responding to an invitation takes the token and nothing else from the
 * form. Organization, role and invited address come from the invitation row.
 */

const text = (form: FormData, name: string): string => {
  const value = form.get(name);
  return typeof value === "string" ? value : "";
};

const membersPath = (context: TenantContext) => `/${context.organization.slug}/members`;

/**
 * One allowance of invitation emails per account, whatever the session,
 * device or organization. Counted before the service runs, so refused
 * attempts count too.
 */
async function consumeSendAllowance(userId: string): Promise<void> {
  const decision = await consumeRateLimit(invitationSendKey(userId), INVITATION_SENDS_PER_USER);
  if (!decision.allowed) throw rateLimited();
}

/** Sends the email and picks the notice. A failed delivery is reported, not hidden. */
async function deliverAndReport(
  context: TenantContext,
  delivery: InvitationDelivery,
  sent: OrganizationNotice,
): Promise<string> {
  const delivered = await deliverInvitation(delivery);
  return withNotice(membersPath(context), delivered ? sent : "invitation-undelivered");
}

export async function inviteMemberAction(_previous: FormState, form: FormData): Promise<FormState> {
  const context = await requireTenant(text(form, "orgSlug"));
  const values = { email: text(form, "email"), role: text(form, "role") };
  const parsed = inviteMemberSchema.safeParse(values);
  if (!parsed.success) return { status: "error", fieldErrors: fieldErrorsOf(parsed.error), values };

  let destination: string;
  try {
    await consumeSendAllowance(context.user.id);
    const { outcome, delivery } = await inviteMember(context, parsed.data);
    destination = await deliverAndReport(
      context,
      delivery,
      outcome === "created" ? "invitation-sent" : "invitation-resent",
    );
  } catch (error) {
    unstable_rethrow(error);
    return { ...failureState(error, "inviteMember"), values };
  }
  redirect(destination);
}

export async function resendInvitationAction(_previous: FormState, form: FormData): Promise<FormState> {
  const context = await requireTenant(text(form, "orgSlug"));
  const parsed = invitationActionSchema.safeParse({ invitationId: text(form, "invitationId") });
  if (!parsed.success) return failureState(new DomainError("invalid", "invalid_input"), "resendInvitation");

  let destination: string;
  try {
    await consumeSendAllowance(context.user.id);
    const { delivery } = await resendInvitation(context, parsed.data.invitationId);
    destination = await deliverAndReport(context, delivery, "invitation-resent");
  } catch (error) {
    unstable_rethrow(error);
    return failureState(error, "resendInvitation");
  }
  redirect(destination);
}

export async function revokeInvitationAction(_previous: FormState, form: FormData): Promise<FormState> {
  const context = await requireTenant(text(form, "orgSlug"));
  const parsed = invitationActionSchema.safeParse({ invitationId: text(form, "invitationId") });
  if (!parsed.success) return failureState(new DomainError("invalid", "invalid_input"), "revokeInvitation");

  try {
    await revokeInvitation(context, parsed.data.invitationId);
  } catch (error) {
    unstable_rethrow(error);
    return failureState(error, "revokeInvitation");
  }
  redirect(withNotice(membersPath(context), "invitation-revoked"));
}

/**
 * Accepts an invitation for the signed-in user. Reached only by submitting
 * the form on the invitation page: opening the link never does this.
 */
export async function acceptInvitationAction(_previous: FormState, form: FormData): Promise<FormState> {
  const token = text(form, "token");
  // Signed out (or the session ended while the page was open): sign in, then
  // come back to the invitation page to press the button.
  const session = await requireSession(`${INVITATION_PATH}?token=${encodeURIComponent(token)}`);

  let destination: string;
  try {
    // The user id is the session's. Nothing else in the form is read.
    const { organizationSlug, outcome } = await acceptInvitation(token, session.user.id);
    destination = withNotice(`/${organizationSlug}`, outcome === "already_member" ? "already-member" : "joined");
  } catch (error) {
    unstable_rethrow(error);
    return failureState(error, "acceptInvitation");
  }
  redirect(destination);
}

export async function declineInvitationAction(_previous: FormState, form: FormData): Promise<FormState> {
  try {
    await declineInvitation(text(form, "token"));
  } catch (error) {
    unstable_rethrow(error);
    return failureState(error, "declineInvitation");
  }
  redirect(`${INVITATION_PATH}?declined=1`);
}
