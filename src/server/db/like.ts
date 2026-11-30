/**
 * Prepares user-typed search text for Prisma's `contains` / `startsWith`.
 *
 * Those become SQL LIKE patterns, and Prisma passes the value through as it
 * is: `%` and `_` typed into a search box would act as wildcards ("%" would
 * match everything). The value is always a bound parameter, so this is not
 * injection, but a search for "100%" should find "100%", not anything
 * starting with "100".
 *
 * Escapes the two wildcards and the escape character itself, trims, and
 * bounds the length. Returns undefined for an empty search.
 */
export function searchTerm(value: unknown, maxLength = 100): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.trim().slice(0, maxLength);
  return text === "" ? undefined : text.replace(/[\\%_]/g, "\\$&");
}