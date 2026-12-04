/**
 * The security headers sent with every response. Pure, so `next.config.ts`
 * and the tests build them the same way. The reasoning behind each value,
 * and behind the two `'unsafe-inline'` allowances, is in
 * docs/security-review.md.
 */

export interface SecurityHeader {
  key: string;
  value: string;
}

/**
 * The Content-Security-Policy.
 *
 * Scripts: `'self'` plus `'unsafe-inline'`. Next.js delivers each page's data
 * as inline scripts whose content differs per response, and the theme script
 * in <head> is inline so that it runs before the first paint. A nonce would
 * cover both, but a nonce needs every page rendered per request and cannot be
 * combined with the prerendered shells this application is built on (Cache
 * Components); hashes cannot cover content that differs per response. No
 * script from another origin can load, and `'unsafe-eval'` is allowed in
 * development only, where React needs it for its error overlay.
 *
 * Styles: `'unsafe-inline'` because the chart library positions and sizes
 * with `style` attributes, organizations' brand colours are applied the same
 * way, and two UI libraries add a <style> element at run time.
 */
export function contentSecurityPolicy(production: boolean): string {
  const directives: [string, string[]][] = [
    ["default-src", ["'self'"]],
    ["script-src", ["'self'", "'unsafe-inline'", ...(production ? [] : ["'unsafe-eval'"])]],
    ["style-src", ["'self'", "'unsafe-inline'"]],
    ["img-src", ["'self'", "data:", "blob:"]],
    ["font-src", ["'self'"]],
    // Development adds the hot-reload socket.
    ["connect-src", ["'self'", ...(production ? [] : ["ws:", "wss:"])]],
    ["media-src", ["'self'"]],
    ["manifest-src", ["'self'"]],
    ["worker-src", ["'self'"]],
    ["frame-src", ["'none'"]],
    ["object-src", ["'none'"]],
    ["base-uri", ["'self'"]],
    ["form-action", ["'self'"]],
    ["frame-ancestors", ["'none'"]],
  ];
  return directives.map(([name, sources]) => `${name} ${sources.join(" ")}`).join("; ");
}

/** Browser features NEXUS never uses, denied for this origin and for anything it might embed. */
export const DENIED_FEATURES = [
  "accelerometer",
  "autoplay",
  "bluetooth",
  "browsing-topics",
  "camera",
  "display-capture",
  "encrypted-media",
  "fullscreen",
  "geolocation",
  "gyroscope",
  "hid",
  "idle-detection",
  "magnetometer",
  "microphone",
  "midi",
  "payment",
  "picture-in-picture",
  "publickey-credentials-get",
  "screen-wake-lock",
  "serial",
  "usb",
  "xr-spatial-tracking",
] as const;

export const permissionsPolicy = (): string => DENIED_FEATURES.map((feature) => `${feature}=()`).join(", ");

/** Two years, including subdomains. Browsers ignore it on a plain-HTTP response. */
export const STRICT_TRANSPORT_SECURITY = "max-age=63072000; includeSubDomains";

/** Every header, for every response. HSTS only in production: a development server is not served over HTTPS. */
export function securityHeaders(production: boolean): SecurityHeader[] {
  return [
    { key: "Content-Security-Policy", value: contentSecurityPolicy(production) },
    { key: "Permissions-Policy", value: permissionsPolicy() },
    { key: "X-Content-Type-Options", value: "nosniff" },
    // For browsers that predate frame-ancestors.
    { key: "X-Frame-Options", value: "DENY" },
    { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
    { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
    ...(production ? [{ key: "Strict-Transport-Security", value: STRICT_TRANSPORT_SECURITY }] : []),
  ];
}
