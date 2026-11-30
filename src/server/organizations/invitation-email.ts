import "server-only";

import { siteConfig } from "@/config/site";
import { getServerEnv } from "@/lib/env";
import { mailer } from "@/server/email";
import { emailLayout, tokenLink } from "@/server/email/layout";
import type { EmailMessage, Mailer } from "@/server/email/mailer";
import { roleLabels, type Role } from "@/server/rbac/roles";

export const INVITATION_PATH = "/invite";

/**
 * What has to be emailed after an invitation is created or resent. It holds
 * the raw token, which exists nowhere else: not in the database, not in the
 * audit trail, not in logs. It is passed to `deliverInvitation` and dropped.
 */
export interface InvitationDelivery {
  email: string;
  token: string;
  role: Role;
  organizationName: string;
  inviterName: string;
  expiresAt: Date;
}

const expiryFormat = new Intl.DateTimeFormat("en-GB", {
  dateStyle: "long",
  timeStyle: "short",
  timeZone: "UTC",
});

export function invitationEmail(delivery: InvitationDelivery, appUrl: string): EmailMessage {
  const url = tokenLink(appUrl, INVITATION_PATH, delivery.token);
  const role = roleLabels[delivery.role].toLowerCase();
  const article = /^[aeiou]/.test(role) ? "an" : "a";
  const lines = [
    `${delivery.inviterName} has invited you to join ${delivery.organizationName} on ${siteConfig.name} as ${article} ${role}.`,
    `Open the link and choose Accept. You will need to sign in, or create an account, with this email address. The invitation expires on ${expiryFormat.format(delivery.expiresAt)} UTC.`,
  ];
  const footer = "If you were not expecting this, you can ignore this email. Nothing happens unless you accept.";

  return {
    to: delivery.email,
    subject: `${delivery.inviterName} invited you to ${delivery.organizationName} on ${siteConfig.name}`,
    text: [...lines, url, footer].join("\n\n"),
    html: emailLayout(`Join ${delivery.organizationName}`, [...lines, footer], {
      label: "View invitation",
      url,
    }),
  };
}

/**
 * Sends the invitation email. Called after the transaction that created or
 * rotated the invitation has committed, never inside it: a slow or failing
 * mail server must not hold database locks, and an email must never go out
 * for an invitation that was rolled back.
 *
 * Returns false when delivery failed. The invitation then still exists and
 * is consistent; its token is simply unknown to everyone, and a resend
 * issues a new one.
 */
export async function deliverInvitation(
  delivery: InvitationDelivery,
  transport: { mailer: Mailer; appUrl: string } = { mailer: mailer(), appUrl: getServerEnv().APP_URL },
): Promise<boolean> {
  try {
    await transport.mailer.send(invitationEmail(delivery, transport.appUrl));
    return true;
  } catch {
    // The mailer has logged the failure without the message body. Nothing
    // about the token or the recipient is logged here.
    return false;
  }
}
