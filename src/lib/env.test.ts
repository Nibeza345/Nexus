import { describe, expect, it } from "vitest";

import {
  DEV_SMTP,
  EnvValidationError,
  EXAMPLE_AUTH_SECRET,
  parseServerEnv,
} from "./env";

/** A complete, valid production configuration. */
const valid = {
  NODE_ENV: "production",
  APP_URL: "https://nexus.example.com",
  DATABASE_URL: "postgresql://user:pass@db.internal:5432/nexus?schema=public",
  AUTH_SECRET: "k3Jx9mQ2vT7pL5nR8wY1zB4cF6hD0sAe-prod-secret",
  SMTP_HOST: "smtp.example.com",
  SMTP_PORT: "587",
  SMTP_USER: "apikey",
  SMTP_PASSWORD: "smtp-password",
  EMAIL_FROM: "NEXUS <no-reply@nexus.example.com>",
  AUTH_PROXY_SECRET: "proxy-shared-secret-0123456789-abcdefghij",
};
/** The minimum a development machine needs. */
const required = { DATABASE_URL: valid.DATABASE_URL, AUTH_SECRET: valid.AUTH_SECRET };

describe("parseServerEnv", () => {
  it("accepts a complete production configuration", () => {
    expect(parseServerEnv(valid)).toEqual({
      ...valid,
      SMTP_PORT: 587,
      SMTP_SECURE: false,
      AUTH_TRUSTED_PROXIES: [],
      AUTH_IP_HEADER: "x-forwarded-for",
    });
  });

  it("accepts a custom client-IP header and rejects an invalid header name", () => {
    expect(parseServerEnv({ ...required, AUTH_IP_HEADER: "CF-Connecting-IP" }).AUTH_IP_HEADER).toBe(
      "cf-connecting-ip",
    );
    expect(() => parseServerEnv({ ...required, AUTH_IP_HEADER: "x forwarded: for" })).toThrow(
      /AUTH_IP_HEADER/,
    );
  });

  it("applies development defaults for optional variables", () => {
    const env = parseServerEnv(required);
    expect(env).toMatchObject({
      NODE_ENV: "development",
      APP_URL: "http://localhost:3000",
      SMTP_HOST: DEV_SMTP.host,
      SMTP_PORT: DEV_SMTP.port,
      SMTP_SECURE: false,
      EMAIL_FROM: DEV_SMTP.from,
      AUTH_TRUSTED_PROXIES: [],
    });
    expect(env.SMTP_USER).toBeUndefined();
  });

  it("treats an empty value as not set", () => {
    const env = parseServerEnv({ ...required, APP_URL: "", SMTP_USER: "", SMTP_PASSWORD: "" });
    expect(env.APP_URL).toBe("http://localhost:3000");
    expect(env.SMTP_USER).toBeUndefined();
  });

  it("accepts the postgres:// scheme alias", () => {
    const env = parseServerEnv({ ...required, DATABASE_URL: "postgres://u:p@localhost/db" });
    expect(env.DATABASE_URL).toBe("postgres://u:p@localhost/db");
  });

  it("rejects a missing DATABASE_URL and names the variable", () => {
    expect(() => parseServerEnv({})).toThrow(EnvValidationError);
    expect(() => parseServerEnv({})).toThrow(/DATABASE_URL/);
  });

  it("rejects a non-PostgreSQL connection string", () => {
    expect(() =>
      parseServerEnv({ ...required, DATABASE_URL: "mysql://u:p@localhost/db" }),
    ).toThrow(/postgresql:\/\//);
  });

  it("rejects an APP_URL with a trailing slash", () => {
    expect(() =>
      parseServerEnv({ ...valid, APP_URL: "https://nexus.example.com/" }),
    ).toThrow(/must not end with a slash/);
  });

  it("reports every problem at once, without echoing secret values", () => {
    let caught: unknown;
    try {
      parseServerEnv({
        NODE_ENV: "staging",
        APP_URL: "not a url",
        DATABASE_URL: "mysql://root:hunter2@localhost/db",
        AUTH_SECRET: "short-secret-value",
        SMTP_PASSWORD: "smtp-hunter3",
      });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(EnvValidationError);
    const error = caught as EnvValidationError;
    expect(error.issues.length).toBeGreaterThanOrEqual(4);
    for (const secret of ["hunter2", "short-secret-value", "smtp-hunter3"]) {
      expect(error.message).not.toContain(secret);
    }
  });

  describe("AUTH_SECRET", () => {
    it("is required", () => {
      expect(() => parseServerEnv({ DATABASE_URL: valid.DATABASE_URL })).toThrow(/AUTH_SECRET/);
    });

    it("must be at least 32 characters", () => {
      expect(() => parseServerEnv({ ...required, AUTH_SECRET: "too-short" })).toThrow(
        /at least 32 characters/,
      );
    });

    it("accepts the example value in development but refuses it in production", () => {
      const withExample = { ...valid, AUTH_SECRET: EXAMPLE_AUTH_SECRET };
      expect(parseServerEnv({ ...withExample, NODE_ENV: "development" }).AUTH_SECRET).toBe(
        EXAMPLE_AUTH_SECRET,
      );
      expect(() => parseServerEnv({ ...withExample, NODE_ENV: "production" })).toThrow(
        /must not be the example value/,
      );
    });
  });

  describe("APP_URL in production", () => {
    it("must use https", () => {
      expect(() =>
        parseServerEnv({ ...valid, APP_URL: "http://nexus.example.com" }),
      ).toThrow(/must use https in production/);
    });

    it.each(["http://localhost:3000", "http://127.0.0.1:3000"])(
      "allows %s so a production build can run locally",
      (url) => {
        expect(parseServerEnv({ ...valid, APP_URL: url }).APP_URL).toBe(url);
      },
    );

    it("allows plain http outside production", () => {
      const env = parseServerEnv({
        ...valid,
        NODE_ENV: "development",
        APP_URL: "http://nexus.internal",
      });
      expect(env.APP_URL).toBe("http://nexus.internal");
    });
  });

  describe("email", () => {
    it.each(["SMTP_HOST", "SMTP_PORT", "EMAIL_FROM"] as const)(
      "requires %s in production instead of falling back to the mail catcher",
      (name) => {
        const { [name]: _omitted, ...rest } = valid;
        expect(() => parseServerEnv(rest)).toThrow(new RegExp(`${name} is required in production`));
      },
    );

    it("requires SMTP_USER and SMTP_PASSWORD together", () => {
      expect(() => parseServerEnv({ ...required, SMTP_USER: "only-user" })).toThrow(
        /must be set together/,
      );
      expect(() => parseServerEnv({ ...required, SMTP_PASSWORD: "only-password" })).toThrow(
        /must be set together/,
      );
    });

    it("rejects a non-numeric or out-of-range port", () => {
      expect(() => parseServerEnv({ ...required, SMTP_PORT: "abc" })).toThrow(/SMTP_PORT/);
      expect(() => parseServerEnv({ ...required, SMTP_PORT: "70000" })).toThrow(/SMTP_PORT/);
    });

    it("parses SMTP_SECURE as a boolean", () => {
      expect(parseServerEnv({ ...required, SMTP_SECURE: "true" }).SMTP_SECURE).toBe(true);
      expect(() => parseServerEnv({ ...required, SMTP_SECURE: "yes" })).toThrow(/SMTP_SECURE/);
    });

    it("rejects an EMAIL_FROM without an address", () => {
      expect(() => parseServerEnv({ ...required, EMAIL_FROM: "NEXUS" })).toThrow(/EMAIL_FROM/);
    });
  });

  describe("client IP source", () => {
    const { AUTH_PROXY_SECRET: _secret, ...withoutSource } = valid;

    it("production refuses to start when no client IP source is declared", () => {
      expect(() => parseServerEnv(withoutSource)).toThrow(/production needs a client IP source/);
    });

    it.each([
      ["a proxy secret", { AUTH_PROXY_SECRET: valid.AUTH_PROXY_SECRET }],
      ["trusted proxies", { AUTH_TRUSTED_PROXIES: "10.0.0.0/8" }],
      ["an explicit header", { AUTH_IP_HEADER: "cf-connecting-ip" }],
      ["the default header, stated explicitly", { AUTH_IP_HEADER: "x-forwarded-for" }],
    ])("production accepts %s as the declaration", (_label, extra) => {
      expect(() => parseServerEnv({ ...withoutSource, ...extra })).not.toThrow();
    });

    it("is not required on localhost or outside production", () => {
      expect(() =>
        parseServerEnv({ ...withoutSource, APP_URL: "http://localhost:3000" }),
      ).not.toThrow();
      expect(() => parseServerEnv({ ...withoutSource, NODE_ENV: "development" })).not.toThrow();
    });

    it("the proxy secret must be at least 32 characters, and is never echoed", () => {
      try {
        parseServerEnv({ ...required, AUTH_PROXY_SECRET: "too-short-secret" });
        expect.unreachable();
      } catch (error) {
        expect((error as Error).message).toMatch(/AUTH_PROXY_SECRET must be at least 32/);
        expect((error as Error).message).not.toContain("too-short-secret");
      }
    });

    it("NEXUS's internal headers cannot be chosen as the IP header", () => {
      for (const name of ["x-nexus-client-ip", "X-Nexus-Proxy-Secret"]) {
        expect(() => parseServerEnv({ ...required, AUTH_IP_HEADER: name })).toThrow(
          /internal headers/,
        );
      }
    });
  });

  describe("AUTH_TRUSTED_PROXIES", () => {
    it("parses a comma-separated list of addresses and ranges", () => {
      const env = parseServerEnv({
        ...required,
        AUTH_TRUSTED_PROXIES: "10.0.0.0/8, 127.0.0.1 ,::1/128",
      });
      expect(env.AUTH_TRUSTED_PROXIES).toEqual(["10.0.0.0/8", "127.0.0.1", "::1/128"]);
    });

    it.each(["10.0.0.0/8, my-proxy", "10.0.0.0/33", "10.0.0/8", "999.1.1.1", "::/129"])(
      "rejects %j instead of silently trusting nothing",
      (value) => {
        expect(() => parseServerEnv({ ...required, AUTH_TRUSTED_PROXIES: value })).toThrow(
          /AUTH_TRUSTED_PROXIES/,
        );
      },
    );
  });
});
