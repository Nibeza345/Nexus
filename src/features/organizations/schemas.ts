import { z } from "zod";

import { hasLineOrDirectionControls } from "@/lib/organization-name";
import { ROLES } from "@/server/rbac/roles";

import { CURRENCY_CODES, isTimeZone } from "./options";
import { slugProblem, SLUG_MAX_LENGTH } from "./slug";

/** Validation for organization forms. Messages are shown next to the field. */

const organizationName = z
  .string("Enter a name.")
  .trim()
  .min(2, "Use at least 2 characters.")
  .max(80, "Use at most 80 characters.")
  .refine((value) => !hasLineOrDirectionControls(value), "Use one line of plain text, without hidden formatting characters.");

export const slugMessages = {
  slug_invalid:
    "Use 3 to 48 lowercase letters, digits and single hyphens. It must start and end with a letter or digit.",
  slug_reserved: "That address is reserved. Choose another.",
  slug_taken: "That address is already in use. Choose another.",
} as const;

const slug = z
  .string("Enter an address.")
  .trim()
  .max(SLUG_MAX_LENGTH + 20, slugMessages.slug_invalid)
  .superRefine((value, context) => {
    const problem = slugProblem(value);
    if (problem) context.addIssue({ code: "custom", message: slugMessages[problem] });
  });

export const createOrganizationSchema = z.object({ name: organizationName, slug });

export const organizationSettingsSchema = z.object({
  name: organizationName,
  // An empty field means "no brand colour".
  brandColor: z
    .string()
    .trim()
    .transform((value) => (value === "" ? null : value.toLowerCase()))
    .refine((value) => value === null || /^#[0-9a-f]{6}$/.test(value), "Use a colour like #4f46e5."),
  currency: z
    .string("Choose a currency.")
    .refine((value) => CURRENCY_CODES.includes(value), "Choose a currency from the list."),
  timezone: z.string("Choose a time zone.").refine(isTimeZone, "Choose a time zone from the list."),
});

const memberId = z.uuid("Unknown member.");

export const memberActionSchema = z.object({ memberId });
export const changeRoleSchema = z.object({ memberId, role: z.enum(ROLES, "Choose a role.") });
export const deleteOrganizationSchema = z.object({ confirmation: z.string().max(100) });

export const inviteMemberSchema = z.object({
  email: z
    .string("Enter an email address.")
    .trim()
    .max(254, "That address is too long.")
    .pipe(z.email("Enter a valid email address.")),
  // Any role parses. Whether this actor may invite with it, and that nobody
  // may invite an owner, is decided by the service against the database.
  role: z.enum(ROLES, "Choose a role."),
});
export const invitationActionSchema = z.object({ invitationId: z.uuid("Unknown invitation.") });
