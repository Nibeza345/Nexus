import "server-only";

import { siteConfig } from "@/config/site";
import { emailLayout as layout, tokenLink as linkTo } from "@/server/email/layout";
import type { EmailMessage } from "@/server/email/mailer";

/**
 * Authentication emails. Links point at NEXUS pages, never straight at an
 * auth API endpoint: opening a link only shows a page, and the action happens
 * on an explicit POST. That stops mail scanners that pre-fetch links from
 * verifying an address or consuming a sign-in on the user's behalf.
 */

export const VERIFY_EMAIL_PATH = "/verify-email";
export const RESET_PASSWORD_PATH = "/reset-password";

export function verificationEmail(input: {
  to: string;
  name: string;
  appUrl: string;
  token: string;
}): EmailMessage {
  const url = linkTo(input.appUrl, VERIFY_EMAIL_PATH, input.token);
  const lines = [
    `Hi ${input.name},`,
    `Confirm this email address to finish creating your ${siteConfig.name} account. The link expires in 1 hour.`,
  ];
  const footer = "If you did not create an account, you can ignore this email.";
  return {
    to: input.to,
    subject: `Confirm your email for ${siteConfig.name}`,
    text: [...lines, url, footer].join("\n\n"),
    html: layout("Confirm your email", [...lines, footer], { label: "Confirm email", url }),
  };
}

export function passwordResetEmail(input: {
  to: string;
  name: string;
  appUrl: string;
  token: string;
}): EmailMessage {
  const url = linkTo(input.appUrl, RESET_PASSWORD_PATH, input.token);
  const lines = [
    `Hi ${input.name},`,
    `We received a request to reset your ${siteConfig.name} password. The link expires in 1 hour and can be used once.`,
  ];
  const footer =
    "If you did not ask for this, you can ignore this email. Your password has not changed.";
  return {
    to: input.to,
    subject: `Reset your ${siteConfig.name} password`,
    text: [...lines, url, footer].join("\n\n"),
    html: layout("Reset your password", [...lines, footer], { label: "Choose a new password", url }),
  };
}

export function passwordChangedEmail(input: { to: string; name: string }): EmailMessage {
  const lines = [
    `Hi ${input.name},`,
    `The password for your ${siteConfig.name} account was just changed, and you have been signed out on all other devices.`,
    "If this was not you, reset your password immediately from the sign-in page.",
  ];
  return {
    to: input.to,
    subject: `Your ${siteConfig.name} password was changed`,
    text: lines.join("\n\n"),
    html: layout("Your password was changed", lines),
  };
}

/** Sent to the real owner when someone tries to register with their email. */
export function existingAccountEmail(input: { to: string; name: string; appUrl: string }): EmailMessage {
  const signIn = new URL("/sign-in", input.appUrl).toString();
  const lines = [
    `Hi ${input.name},`,
    `Someone tried to create a ${siteConfig.name} account with this email address, but you already have one.`,
    "If that was you, sign in instead. If you have forgotten your password, you can reset it from the sign-in page.",
    "If it was not you, no action is needed. Your account is unchanged.",
  ];
  return {
    to: input.to,
    subject: `You already have a ${siteConfig.name} account`,
    text: [...lines, signIn].join("\n\n"),
    html: layout("You already have an account", lines, { label: "Sign in", url: signIn }),
  };
}
