/**
 * Validates a post-sign-in destination taken from the URL (`?next=`).
 *
 * Only same-origin paths are allowed. Anything that a browser could resolve
 * to another origin is replaced by the fallback, so the sign-in page cannot
 * be used as an open redirect in a phishing link.
 */
export function safeRedirectPath(value: unknown, fallback: string): string {
  if (typeof value !== "string" || value.length === 0 || value.length > 2048) {
    return fallback;
  }
  // Must be an absolute path. "//host" and "/\host" are protocol-relative
  // URLs to browsers; control characters and backslashes are never valid.
  if (!value.startsWith("/") || value.startsWith("//")) return fallback;
  if (/[\\\u0000-\u001f\u007f]/.test(value)) return fallback;

  try {
    // Resolve against a dummy origin; a safe path cannot change it.
    const base = "http://nexus.invalid";
    const resolved = new URL(value, base);
    if (resolved.origin !== base) return fallback;
    return `${resolved.pathname}${resolved.search}${resolved.hash}`;
  } catch {
    return fallback;
  }
}
