/**
 * How recently the user must have signed in to perform a destructive,
 * hard-to-undo action (deleting an organization, transferring ownership).
 *
 * A session lasts seven days. Requiring a recent sign-in for these actions
 * means a session left open on a shared or stolen device cannot be used to
 * give an organization away.
 */
export const FRESH_SESSION_SECONDS = 10 * 60;

export function isFreshSession(createdAt: Date, now: Date = new Date()): boolean {
  const ageSeconds = (now.getTime() - createdAt.getTime()) / 1000;
  // A creation time in the future is not "fresh": it is wrong.
  return ageSeconds >= 0 && ageSeconds <= FRESH_SESSION_SECONDS;
}
