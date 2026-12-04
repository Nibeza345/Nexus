/**
 * The framework's opaque reference for a server error (its `digest`), if the
 * value has one and it looks like one. Shown to the person so they can quote
 * it; it matches a line in the server log and says nothing by itself.
 */
export function referenceOf(error: unknown): string | null {
  if (typeof error !== "object" || error === null) return null;
  const digest = (error as { digest?: unknown }).digest;
  return typeof digest === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(digest) ? digest : null;
}