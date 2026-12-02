/**
 * One-off confirmations shown on the account page after a redirect.
 *
 * Actions that change the session cookie re-render the page and remount its
 * forms, which discards any state a form was holding. So they redirect to
 * `/account?notice=<key>` and the page renders the message for that key.
 * The key is looked up in this closed list; arbitrary text from the URL is
 * never displayed.
 */
export const accountNotices = {
  verified: "Your email is confirmed and you are signed in.",
  "password-changed": "Password changed. You have been signed out on your other devices.",
  "device-signed-out": "That device has been signed out.",
  "devices-signed-out": "All other devices have been signed out.",
  "profile-saved": "Your name has been updated.",
} as const;

export type AccountNotice = keyof typeof accountNotices;

export function accountNoticeFor(value: unknown): string | undefined {
  return typeof value === "string" && Object.hasOwn(accountNotices, value)
    ? accountNotices[value as AccountNotice]
    : undefined;
}

export const accountPathWithNotice = (notice: AccountNotice): string =>
  `/account?notice=${notice}`;
