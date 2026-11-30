import { describe, expect, it } from "vitest";

import {
  attributeRequest,
  CLIENT_IP_HEADER,
  createClientIpResolver,
  PROXY_SECRET_HEADER,
  type ClientIpConfig,
} from "./client-ip";

const XFF = "x-forwarded-for";
const SECRET = "proxy-shared-secret-0123456789-abcdefghij";
const headers = (init: Record<string, string>) => new Headers(init);
const resolver = (config: Partial<ClientIpConfig> = {}) =>
  createClientIpResolver({ header: XFF, trustedProxies: [], ...config });

describe("no trust declared (development)", () => {
  const resolve = resolver();

  it("uses a single address, as Next.js writes it from the socket", () => {
    expect(resolve(headers({ [XFF]: "203.0.113.7" }))).toBe("203.0.113.7");
    expect(resolve(headers({ [XFF]: "::1" }))).toBe("::1");
  });

  it("refuses a list: something appended to it that was never declared", () => {
    expect(resolve(headers({ [XFF]: "1.1.1.1, 203.0.113.7" }))).toBeNull();
  });

  it("is unattributed when the header is missing or empty", () => {
    expect(resolve(headers({}))).toBeNull();
    expect(resolve(headers({ [XFF]: "" }))).toBeNull();
  });
});

describe("trusted proxies", () => {
  const resolve = resolver({ trustedProxies: ["10.0.0.0/8", "192.168.1.5", "fd00::/8"] });

  it("takes the right-most address that is not a trusted proxy", () => {
    expect(resolve(headers({ [XFF]: "203.0.113.7, 10.0.0.1" }))).toBe("203.0.113.7");
    expect(resolve(headers({ [XFF]: "203.0.113.7, 10.0.0.1, 192.168.1.5" }))).toBe("203.0.113.7");
    expect(resolve(headers({ [XFF]: "203.0.113.7" }))).toBe("203.0.113.7");
  });

  it("ignores every address the client put in front of its own", () => {
    for (const forged of ["1.1.1.1", "1.1.1.1, 2.2.2.2", "10.0.0.9", "127.0.0.1", "::1"]) {
      expect(resolve(headers({ [XFF]: `${forged}, 203.0.113.7, 10.0.0.1` })), forged).toBe(
        "203.0.113.7",
      );
    }
  });

  it("a client cannot pose as a trusted proxy to promote a forged address", () => {
    // The client sends "victim, 10.0.0.1"; the real proxy appends the client.
    expect(resolve(headers({ [XFF]: "198.51.100.1, 10.0.0.1, 203.0.113.7, 10.0.0.2" }))).toBe(
      "203.0.113.7",
    );
  });

  it("is unattributed when every hop is a trusted proxy", () => {
    expect(resolve(headers({ [XFF]: "10.0.0.1, 10.0.0.2" }))).toBeNull();
  });

  it("matches IPv6 ranges and an IPv4 address written as IPv6", () => {
    expect(resolve(headers({ [XFF]: "2001:db8::7, fd00::1" }))).toBe("2001:db8::7");
    expect(resolve(headers({ [XFF]: "203.0.113.7, ::ffff:10.0.0.1" }))).toBe("203.0.113.7");
    expect(resolve(headers({ [XFF]: "::FFFF:203.0.113.7, 10.0.0.1" }))).toBe("203.0.113.7");
  });

  it("only an exact single address is trusted when no prefix is given", () => {
    expect(resolve(headers({ [XFF]: "203.0.113.7, 192.168.1.6" }))).toBe("192.168.1.6");
  });
});

describe("malformed input is never trusted", () => {
  const cases = [
    "not-an-ip",
    "203.0.113.7:443",
    "203.0.113.999",
    "203.0.113.7, garbage",
    "garbage, 203.0.113.7",
    "203.0.113.7,",
    ",203.0.113.7",
    "203.0.113.7 203.0.113.8",
    "<script>alert(1)</script>",
    "203.0.113.7\r\nx-nexus-client-ip: 1.1.1.1",
  ];

  it.each(cases)("%j is unattributed, with and without trusted proxies", (value) => {
    let input: Headers;
    try {
      input = headers({ [XFF]: value });
    } catch {
      return; // The runtime itself rejects the header (e.g. CR/LF injection).
    }
    expect(resolver()(input)).toBeNull();
    expect(resolver({ trustedProxies: ["10.0.0.0/8"] })(input)).toBeNull();
  });
});

describe("proxy secret", () => {
  const resolve = resolver({ proxySecret: SECRET });

  it("believes the header only when the request carries the secret", () => {
    expect(resolve(headers({ [XFF]: "203.0.113.7", [PROXY_SECRET_HEADER]: SECRET }))).toBe(
      "203.0.113.7",
    );
  });

  it.each([
    ["no secret", {}],
    ["a wrong secret", { [PROXY_SECRET_HEADER]: "wrong-secret-wrong-secret-wrong-secret-00" }],
    ["a prefix of the secret", { [PROXY_SECRET_HEADER]: SECRET.slice(0, -1) }],
    ["the secret with extra characters", { [PROXY_SECRET_HEADER]: `${SECRET}x` }],
    ["an empty secret", { [PROXY_SECRET_HEADER]: "" }],
  ])("a direct connection with %s is unattributed, whatever address it claims", (_label, extra) => {
    expect(resolve(headers({ [XFF]: "203.0.113.7", ...extra }))).toBeNull();
  });

  it("combines with trusted proxies", () => {
    const both = resolver({ proxySecret: SECRET, trustedProxies: ["10.0.0.0/8"] });
    const chain = "1.1.1.1, 203.0.113.7, 10.0.0.1";
    expect(both(headers({ [XFF]: chain, [PROXY_SECRET_HEADER]: SECRET }))).toBe("203.0.113.7");
    expect(both(headers({ [XFF]: chain }))).toBeNull();
  });
});

describe("configured header", () => {
  it("reads only the configured header", () => {
    const resolve = resolver({ header: "cf-connecting-ip" });
    expect(resolve(headers({ "cf-connecting-ip": "203.0.113.7", [XFF]: "1.1.1.1" }))).toBe(
      "203.0.113.7",
    );
    expect(resolve(headers({ [XFF]: "1.1.1.1" }))).toBeNull();
  });

  it("never reads the internal header, which belongs to NEXUS", () => {
    expect(resolver()(headers({ [CLIENT_IP_HEADER]: "1.1.1.1" }))).toBeNull();
  });
});

describe("configuration errors stop the application", () => {
  it.each(["10.0.0.0/33", "10.0.0", "my-proxy", "10.0.0.0/8/8", "::/129", ""])(
    "rejects the trusted proxy entry %j",
    (entry) => {
      expect(() => resolver({ trustedProxies: [entry] })).toThrow(/Invalid IP address or CIDR/);
    },
  );
});

describe("attributeRequest", () => {
  const resolve = resolver({ trustedProxies: ["10.0.0.0/8"], proxySecret: SECRET });

  it("replaces a client-supplied internal header with the resolved address", () => {
    const result = attributeRequest(
      headers({
        [XFF]: "1.1.1.1, 203.0.113.7, 10.0.0.1",
        [PROXY_SECRET_HEADER]: SECRET,
        [CLIENT_IP_HEADER]: "6.6.6.6",
        cookie: "a=b",
      }),
      resolve,
    );
    expect(result.get(CLIENT_IP_HEADER)).toBe("203.0.113.7");
    expect(result.get("cookie")).toBe("a=b");
  });

  it("removes a client-supplied internal header when the request is unattributed", () => {
    const result = attributeRequest(
      headers({ [XFF]: "203.0.113.7", [CLIENT_IP_HEADER]: "6.6.6.6" }),
      resolve,
    );
    expect(result.has(CLIENT_IP_HEADER)).toBe(false);
  });

  it("never forwards the proxy secret", () => {
    const result = attributeRequest(
      headers({ [XFF]: "203.0.113.7", [PROXY_SECRET_HEADER]: SECRET }),
      resolve,
    );
    expect(result.has(PROXY_SECRET_HEADER)).toBe(false);
  });

  it("does not modify the original headers", () => {
    const original = headers({ [XFF]: "203.0.113.7", [PROXY_SECRET_HEADER]: SECRET });
    attributeRequest(original, resolve);
    expect(original.get(PROXY_SECRET_HEADER)).toBe(SECRET);
    expect(original.has(CLIENT_IP_HEADER)).toBe(false);
  });
});
