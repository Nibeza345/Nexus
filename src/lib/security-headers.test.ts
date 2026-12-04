import { describe, expect, it } from "vitest";

import { contentSecurityPolicy, DENIED_FEATURES, permissionsPolicy, securityHeaders } from "./security-headers";

const directivesOf = (policy: string) =>
  new Map(
    policy.split(";").map((part) => {
      const [name, ...sources] = part.trim().split(/\s+/);
      return [name!, sources] as const;
    }),
  );

describe("contentSecurityPolicy", () => {
  it("in production: nothing from another origin, no eval, no plugins, no framing, forms and <base> to this site only", () => {
    const csp = directivesOf(contentSecurityPolicy(true));
    expect(csp.get("default-src")).toEqual(["'self'"]);
    expect(csp.get("object-src")).toEqual(["'none'"]);
    expect(csp.get("base-uri")).toEqual(["'self'"]);
    expect(csp.get("form-action")).toEqual(["'self'"]);
    expect(csp.get("frame-ancestors")).toEqual(["'none'"]);
    expect(csp.get("frame-src")).toEqual(["'none'"]);
    expect(csp.get("connect-src")).toEqual(["'self'"]);
    expect(csp.get("font-src")).toEqual(["'self'"]);
    expect(csp.get("img-src")).toEqual(["'self'", "data:", "blob:"]);
    // Scripts: this origin and inline, and exactly that.
    expect(csp.get("script-src")).toEqual(["'self'", "'unsafe-inline'"]);
    expect(csp.get("style-src")).toEqual(["'self'", "'unsafe-inline'"]);
  });

  it("never allows eval, a wildcard, a scheme-wide source or another host in production", () => {
    const policy = contentSecurityPolicy(true);
    expect(policy).not.toContain("unsafe-eval");
    expect(policy).not.toMatch(/(^|\s)\*(\s|;|$)/);
    expect(policy).not.toMatch(/https?:|wss?:/);
    for (const [name, sources] of directivesOf(policy)) {
      for (const source of sources) {
        expect(["'self'", "'none'", "'unsafe-inline'", "data:", "blob:"], `${name} ${source}`).toContain(source);
      }
      // data: and blob: are for images only.
      if (name !== "img-src") expect(sources.filter((source) => source.endsWith(":")), name).toEqual([]);
    }
  });

  it("in development only adds what the dev server needs: eval for React's overlay and the hot-reload socket", () => {
    const production = directivesOf(contentSecurityPolicy(true));
    const development = directivesOf(contentSecurityPolicy(false));
    expect(development.get("script-src")).toEqual(["'self'", "'unsafe-inline'", "'unsafe-eval'"]);
    expect(development.get("connect-src")).toEqual(["'self'", "ws:", "wss:"]);
    for (const [name, sources] of production) {
      if (name !== "script-src" && name !== "connect-src") expect(development.get(name), name).toEqual(sources);
    }
    expect([...development.keys()]).toEqual([...production.keys()]);
  });
});

describe("securityHeaders", () => {
  const byKey = (production: boolean) => new Map(securityHeaders(production).map((header) => [header.key, header.value]));

  it("sends the full set in production, including HSTS", () => {
    const headers = byKey(true);
    expect([...headers.keys()].sort()).toEqual(
      [
        "Content-Security-Policy",
        "Cross-Origin-Opener-Policy",
        "Permissions-Policy",
        "Referrer-Policy",
        "Strict-Transport-Security",
        "X-Content-Type-Options",
        "X-Frame-Options",
      ].sort(),
    );
    expect(headers.get("Content-Security-Policy")).toBe(contentSecurityPolicy(true));
    expect(headers.get("Strict-Transport-Security")).toBe("max-age=63072000; includeSubDomains");
    expect(headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(headers.get("X-Frame-Options")).toBe("DENY");
    expect(headers.get("Referrer-Policy")).toBe("strict-origin-when-cross-origin");
    expect(headers.get("Cross-Origin-Opener-Policy")).toBe("same-origin");
  });

  it("does not send HSTS outside production, and uses the development policy there", () => {
    const headers = byKey(false);
    expect(headers.has("Strict-Transport-Security")).toBe(false);
    expect(headers.get("Content-Security-Policy")).toBe(contentSecurityPolicy(false));
    expect(headers.size).toBe(byKey(true).size - 1);
  });

  it("denies every listed browser feature, to this origin and to anything embedded", () => {
    const policy = permissionsPolicy();
    expect(policy.split(", ")).toEqual(DENIED_FEATURES.map((feature) => `${feature}=()`));
    for (const feature of ["camera", "microphone", "geolocation", "payment", "usb", "display-capture"]) {
      expect(policy).toContain(`${feature}=()`);
    }
    expect(policy).not.toMatch(/=\((self|\*)|=\*/);
    expect(new Set(DENIED_FEATURES).size).toBe(DENIED_FEATURES.length);
  });
});
