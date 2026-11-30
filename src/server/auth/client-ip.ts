import { createHash, timingSafeEqual } from "node:crypto";

import { createIpSet, normalizeIp } from "@/lib/ip";

/**
 * Decides which client IP address a request is attributed to. That address
 * keys the rate limiter and is recorded on sessions.
 *
 * Why NEXUS does this itself
 * --------------------------
 * The application never sees the TCP peer. Next.js fills X-Forwarded-For
 * from the socket only when the header is absent; when a client sends the
 * header, Next.js passes the client's value through untouched. So a
 * forwarded header is client input unless something in front of the app
 * controls it, and the app has to be told what that something is.
 *
 * The rule is: an address is used only if the configured trust model
 * vouches for it. Otherwise the request is "unattributed" (null). The auth
 * handler then drops every client-supplied IP header, and all unattributed
 * requests share a single rate-limit bucket. A client that cannot be
 * identified can therefore never mint itself a fresh bucket.
 */

/** Set by NEXUS only. Any value a client sends in it is discarded. */
export const CLIENT_IP_HEADER = "x-nexus-client-ip";
/** A shared secret the reverse proxy adds to prove a request came through it. */
export const PROXY_SECRET_HEADER = "x-nexus-proxy-secret";

export interface ClientIpConfig {
  /** Header the proxy (or platform) writes the client address to. */
  header: string;
  /**
   * Proxies whose own addresses may appear in the header. With this set, the
   * client is the right-most entry that is not one of them, so entries a
   * client put in front are ignored.
   */
  trustedProxies: readonly string[];
  /**
   * When set, the header is believed only on requests that carry this secret
   * in PROXY_SECRET_HEADER. This is the only setting that defeats a client
   * connecting to the app directly, bypassing the proxy.
   */
  proxySecret?: string;
}

export type ClientIpResolver = (headers: Headers) => string | null;

const digest = (value: string) => createHash("sha256").update(value).digest();

export function createClientIpResolver(config: ClientIpConfig): ClientIpResolver {
  const isTrustedProxy = createIpSet(config.trustedProxies);
  const hasTrustedProxies = config.trustedProxies.length > 0;
  const expectedSecret = config.proxySecret ? digest(config.proxySecret) : null;

  return (headers) => {
    if (expectedSecret) {
      const presented = headers.get(PROXY_SECRET_HEADER);
      // Compare digests so the comparison is constant-time for any length.
      if (!presented || !timingSafeEqual(digest(presented), expectedSecret)) return null;
    }

    const raw = headers.get(config.header);
    if (!raw) return null;

    const entries = raw.split(",").map((entry) => normalizeIp(entry));
    // One unparseable entry makes the whole header suspect.
    if (entries.length === 0 || entries.some((entry) => entry === null)) return null;
    const hops = entries as string[];

    if (!hasTrustedProxies) {
      // No proxy chain was declared, so the header must be a single address
      // written by whatever controls it. A list means something appended to
      // it that we were not told about: do not guess which entry is real.
      return hops.length === 1 ? (hops[0] ?? null) : null;
    }

    // Walk from the app outwards, skipping declared proxies. The first
    // address that is not one of them is the client; anything to its left
    // was supplied by that client and is ignored.
    for (let index = hops.length - 1; index >= 0; index--) {
      const hop = hops[index];
      if (hop && !isTrustedProxy(hop)) return hop;
    }
    return null;
  };
}

/**
 * Rewrites request headers for the auth handler: removes anything a client
 * could use to claim an address, then states the resolved address (if any)
 * in the one header Better Auth is configured to read.
 */
export function attributeRequest(headers: Headers, resolve: ClientIpResolver): Headers {
  const ip = resolve(headers);
  const attributed = new Headers(headers);
  attributed.delete(CLIENT_IP_HEADER);
  attributed.delete(PROXY_SECRET_HEADER);
  if (ip) attributed.set(CLIENT_IP_HEADER, ip);
  return attributed;
}
