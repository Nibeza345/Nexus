import type { RateLimitRule } from "@/server/security/rate-limit";

/**
 * Limits on creating organizations.
 *
 * Two independent limits, because they stop different things:
 *
 * - Per user: how many organizations one account may create in a rolling
 *   24 hours. Counted from the audit trail inside the creation transaction,
 *   so it follows the account, not the session, device or address. Deleted
 *   organizations still count. This is a cap on creation, not a lock on the
 *   account: nothing else the user does is affected.
 *
 * - Per client address: how many creation attempts one address may make in
 *   ten minutes, successful or not. This bounds abuse spread over many
 *   accounts, and also slows probing for which addresses are taken.
 */
export const ORGANIZATIONS_PER_USER_PER_DAY = 5;
export const ORGANIZATION_CREATION_WINDOW_MS = 24 * 60 * 60 * 1000;

export const ORGANIZATION_CREATION_PER_IP: RateLimitRule = { window: 10 * 60, max: 10 };
export const ORGANIZATION_CREATION_ACTION = "/organizations/create";

/**
 * Invitation emails one member may cause in ten minutes, across every
 * organization they belong to and every session they have. Each invitation
 * also has its own limits (one send a minute, five in total); this bounds the
 * total, so an account cannot be used to send mail in bulk.
 */
export const INVITATION_SENDS_PER_USER: RateLimitRule = { window: 10 * 60, max: 20 };
export const invitationSendKey = (userId: string): string => `user:${userId}|/invitations/send`;
