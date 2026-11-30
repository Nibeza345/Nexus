import { describe, expect, it } from "vitest";

import { createIpSet, isValidCidr, normalizeIp } from "./ip";

describe("normalizeIp", () => {
  it.each([
    ["203.0.113.7", "203.0.113.7"],
    [" 203.0.113.7 ", "203.0.113.7"],
    ["2001:DB8::7", "2001:db8::7"],
    ["::1", "::1"],
    ["::ffff:203.0.113.7", "203.0.113.7"],
    ["::FFFF:10.0.0.1", "10.0.0.1"],
  ])("%j -> %j", (input, expected) => {
    expect(normalizeIp(input)).toBe(expected);
  });

  it.each(["", "localhost", "203.0.113", "203.0.113.256", "203.0.113.7:80", "1.2.3.4, 5.6.7.8", "::ffff:999.1.1.1"])(
    "returns null for %j",
    (input) => {
      expect(normalizeIp(input)).toBeNull();
    },
  );
});

describe("isValidCidr", () => {
  it.each(["10.0.0.0/8", "10.0.0.1", "0.0.0.0/0", "192.168.1.5/32", "::1", "fd00::/8", "::/0", "2001:db8::/128"])(
    "accepts %j",
    (entry) => {
      expect(isValidCidr(entry)).toBe(true);
    },
  );

  it.each(["", "10.0.0.0/33", "10.0.0.0/-1", "10.0.0.0/8/8", "10.0.0/8", "::/129", "proxy.internal", "10.0.0.0/x", "10.0.0.0/"])(
    "rejects %j",
    (entry) => {
      expect(isValidCidr(entry)).toBe(false);
    },
  );
});

describe("createIpSet", () => {
  const inSet = createIpSet(["10.0.0.0/8", "192.168.1.5", "fd00::/8", "::1"]);

  it.each(["10.0.0.1", "10.255.255.255", "192.168.1.5", "fd00::1", "::1", "::ffff:10.1.2.3"])(
    "contains %j",
    (ip) => {
      expect(inSet(ip)).toBe(true);
    },
  );

  it.each(["11.0.0.1", "192.168.1.6", "203.0.113.7", "fe80::1", "2001:db8::1", "not-an-ip", ""])(
    "does not contain %j",
    (ip) => {
      expect(inSet(ip)).toBe(false);
    },
  );

  it("an empty set contains nothing", () => {
    expect(createIpSet([])("10.0.0.1")).toBe(false);
  });

  it("throws on an invalid entry instead of ignoring it", () => {
    expect(() => createIpSet(["10.0.0.0/8", "oops"])).toThrow(/Invalid IP address or CIDR range: "oops"/);
  });
});
