import { BlockList, isIP } from "node:net";

/**
 * IP address helpers built on Node's own parser, so nothing here relies on
 * hand-written address grammar.
 */

/** Canonical text form of an address, or null when it is not one. */
export function normalizeIp(value: string): string | null {
  const candidate = value.trim().toLowerCase();
  if (isIP(candidate) === 0) return null;

  // An IPv4 address written as IPv6 ("::ffff:203.0.113.7") is the same host.
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(candidate);
  return mapped?.[1] && isIP(mapped[1]) === 4 ? mapped[1] : candidate;
}

/** True for a single address or an address with a valid /prefix. */
export function isValidCidr(entry: string): boolean {
  const [address = "", prefix, ...rest] = entry.trim().split("/");
  const family = isIP(address);
  if (family === 0 || rest.length > 0) return false;
  if (prefix === undefined) return true;
  if (!/^\d{1,3}$/.test(prefix)) return false;
  return Number(prefix) <= (family === 4 ? 32 : 128);
}

/**
 * A set of addresses and CIDR ranges. Throws on an invalid entry: a typo in
 * a trust list must stop the application, not silently trust nothing or
 * everything.
 */
export function createIpSet(entries: readonly string[]): (ip: string) => boolean {
  const list = new BlockList();
  for (const entry of entries) {
    if (!isValidCidr(entry)) throw new Error(`Invalid IP address or CIDR range: "${entry}"`);
    const [address = "", prefix] = entry.trim().split("/");
    const family = isIP(address) === 6 ? "ipv6" : "ipv4";
    if (prefix === undefined) list.addAddress(address, family);
    else list.addSubnet(address, Number(prefix), family);
  }

  return (ip) => {
    const normalized = normalizeIp(ip);
    if (!normalized) return false;
    return list.check(normalized, isIP(normalized) === 6 ? "ipv6" : "ipv4");
  };
}
