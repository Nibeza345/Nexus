/**
 * Minimal parser for `Set-Cookie` response headers.
 *
 * Auth requests made from Server Actions run through Better Auth's HTTP
 * handler in-process, so the cookies in its response have to be copied onto
 * the real response by hand. Only the attributes Better Auth emits are
 * understood; anything else is ignored.
 */
export interface ParsedSetCookie {
  name: string;
  value: string;
  httpOnly: boolean;
  secure: boolean;
  path?: string;
  domain?: string;
  maxAge?: number;
  expires?: Date;
  sameSite?: "lax" | "strict" | "none";
}

const SAME_SITE = new Set(["lax", "strict", "none"]);

export function parseSetCookie(header: string): ParsedSetCookie | null {
  const [pair = "", ...attributes] = header.split(";");
  const separator = pair.indexOf("=");
  if (separator <= 0) return null;

  const name = pair.slice(0, separator).trim();
  if (!name) return null;
  let value = pair.slice(separator + 1).trim();
  try {
    value = decodeURIComponent(value);
  } catch {
    // Not percent-encoded; keep the raw value.
  }

  const cookie: ParsedSetCookie = { name, value, httpOnly: false, secure: false };
  for (const attribute of attributes) {
    const index = attribute.indexOf("=");
    const key = (index === -1 ? attribute : attribute.slice(0, index)).trim().toLowerCase();
    const raw = index === -1 ? "" : attribute.slice(index + 1).trim();

    switch (key) {
      case "httponly":
        cookie.httpOnly = true;
        break;
      case "secure":
        cookie.secure = true;
        break;
      case "path":
        cookie.path = raw;
        break;
      case "domain":
        cookie.domain = raw;
        break;
      case "max-age": {
        const seconds = Number(raw);
        if (Number.isInteger(seconds)) cookie.maxAge = seconds;
        break;
      }
      case "expires": {
        const date = new Date(raw);
        if (!Number.isNaN(date.getTime())) cookie.expires = date;
        break;
      }
      case "samesite": {
        const mode = raw.toLowerCase();
        if (SAME_SITE.has(mode)) cookie.sameSite = mode as ParsedSetCookie["sameSite"];
        break;
      }
    }
  }
  return cookie;
}
