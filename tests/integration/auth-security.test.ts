import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { PrismaClient } from "@/generated/prisma/client";
import type { EmailMessage, Mailer } from "@/server/email/mailer";

import {
  createTestAuth,
  createTestPrisma,
  randomIp,
  randomPublicIp,
  registerVerifiedUser,
  STRONG_PASSWORD,
  tokenFromEmail,
  uniqueEmail,
  type AuthResponse,
  type TestAuth,
} from "./support/auth-harness";
import { createTestPool } from "./support/database";

/**
 * Security behaviour of the authentication layer beyond the happy paths:
 * what an error response may contain, which request fields are honoured, how
 * the client address is determined, and what happens when email fails.
 */

let prisma: PrismaClient;
let pool: pg.Pool;
let harness: TestAuth;

beforeAll(() => {
  prisma = createTestPrisma();
  pool = createTestPool();
  harness = createTestAuth(prisma);
});

afterAll(async () => {
  await prisma.$disconnect();
  await pool.end();
});

const userByEmail = async (email: string) =>
  (await pool.query<{ id: string; name: string; email: string; email_verified: boolean }>(
    `SELECT id, name, email, email_verified FROM users WHERE email = $1`,
    [email.toLowerCase()],
  )).rows[0];

/** Anything that would indicate internals leaking into a response body. */
const INTERNALS =
  /prisma|postgres|pg_|sqlstate|select\s|insert\s|update\s|argon2|\$argon|node_modules|\.ts:\d|\.mjs:\d|\bat\s+\w+\s+\(|stack|driverAdapter|P20\d\d/i;

function expectCleanError(response: AuthResponse, label: string) {
  expect(response.raw, `${label}: no internals`).not.toMatch(INTERNALS);
  if (response.body && typeof response.body === "object") {
    const keys = Object.keys(response.body as object);
    for (const key of keys) {
      expect(["code", "message"], `${label}: unexpected key "${key}"`).toContain(key);
    }
  }
  expect(response.setCookies, `${label}: no cookie on failure`).toEqual([]);
}

describe("error responses carry nothing sensitive", () => {
  it("every failing request returns only a code and a message", async () => {
    const { email } = await registerVerifiedUser(harness);
    const unverified = uniqueEmail();
    await harness.client().post("/sign-up/email", { name: "U", email: unverified, password: STRONG_PASSWORD });

    const cases: [string, () => Promise<AuthResponse>, number][] = [
      ["wrong password", () => harness.client().post("/sign-in/email", { email, password: "wrong password 123" }), 401],
      ["unknown email", () => harness.client().post("/sign-in/email", { email: uniqueEmail(), password: STRONG_PASSWORD }), 401],
      ["unverified account", () => harness.client().post("/sign-in/email", { email: unverified, password: STRONG_PASSWORD }), 403],
      ["malformed email", () => harness.client().post("/sign-in/email", { email: "not-an-email", password: STRONG_PASSWORD }), 400],
      ["SQL in the email field", () => harness.client().post("/sign-in/email", { email: "a'; DROP TABLE users;--@x.test", password: STRONG_PASSWORD }), 400],
      ["missing body fields", () => harness.client().post("/sign-in/email", {}), 400],
      ["short password on sign-up", () => harness.client().post("/sign-up/email", { name: "U", email: uniqueEmail(), password: "short" }), 400],
      ["over-long password on sign-up", () => harness.client().post("/sign-up/email", { name: "U", email: uniqueEmail(), password: "x".repeat(129) }), 400],
      ["invalid reset token", () => harness.client().post("/reset-password", { token: "nope-nope-nope-nope", newPassword: STRONG_PASSWORD }), 400],
      ["verify-email over HTTP (disabled)", () => harness.client().get("/verify-email?token=not.a.jwt"), 404],
      ["change password without a session", () => harness.client().post("/change-password", { currentPassword: "a", newPassword: STRONG_PASSWORD }), 401],
      ["list sessions without a session", () => harness.client().get("/list-sessions"), 401],
    ];

    for (const [label, run, status] of cases) {
      const response = await run();
      expect(response.status, label).toBe(status);
      expectCleanError(response, label);
    }
  });

  it("a request body that is not JSON is rejected cleanly", async () => {
    const response = await harness.client().request("POST", "/sign-in/email", {
      headers: { "content-type": "application/json" },
    });
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(response.status).toBeLessThan(500);
    expectCleanError(response, "non-JSON body");
  });

  it("an oversized request body is refused before it reaches the auth library", async () => {
    const response = await harness.client().post("/sign-in/email", {
      email: uniqueEmail(),
      password: "x".repeat(70 * 1024),
    });

    expect(response.status).toBe(413);
    expectCleanError(response, "oversized body");
  });

  it("a database failure produces a generic 500, with no detail about the cause", async () => {
    const broken = prisma.$extends({
      query: {
        $allModels: {
          async $allOperations() {
            throw new Error(
              'Invalid `prisma.user.findFirst()` invocation: connect ECONNREFUSED 10.0.0.5:5432 password="s3cret"',
            );
          },
        },
      },
    }) as unknown as PrismaClient;
    const target = createTestAuth(broken);

    const responses = [
      await target.client().post("/sign-in/email", { email: uniqueEmail(), password: STRONG_PASSWORD }),
      await target.client().post("/sign-up/email", { name: "U", email: uniqueEmail(), password: STRONG_PASSWORD }),
      await target.client().post("/request-password-reset", { email: uniqueEmail() }),
    ];

    for (const response of responses) {
      expect(response.status).toBeGreaterThanOrEqual(500);
      expect(response.raw).not.toMatch(/ECONNREFUSED|10\.0\.0\.5|s3cret|findFirst|invocation/);
      expectCleanError(response, "database failure");
    }
  });

  it("successful responses never include a password hash", async () => {
    const { client, email } = await registerVerifiedUser(harness);
    await client.post("/sign-out");

    const responses = [
      await client.post("/sign-in/email", { email, password: STRONG_PASSWORD }),
      await client.get("/get-session"),
      await client.get("/list-sessions"),
    ];

    for (const response of responses) {
      expect(response.status).toBe(200);
      expect(response.raw).not.toMatch(/argon2|"password"/i);
    }
  });
});

describe("client-supplied fields cannot grant privileges", () => {
  it("sign-up ignores attempts to pre-verify the email or choose the id", async () => {
    const email = uniqueEmail();
    const chosenId = "00000000-0000-7000-8000-000000000001";

    const response = await harness.client().post("/sign-up/email", {
      name: "Sneaky",
      email,
      password: STRONG_PASSWORD,
      emailVerified: true,
      id: chosenId,
      role: "OWNER",
    });
    const user = await userByEmail(email);

    // Either the extra fields are rejected outright, or they are ignored.
    if (response.status === 200) {
      expect(user).toMatchObject({ email_verified: false });
      expect(user!.id).not.toBe(chosenId);
      expect(response.setCookies).toEqual([]);
    } else {
      expect(response.status).toBe(400);
      expect(user).toBeUndefined();
    }
  });

  it("a signed-in user cannot verify or change their email through the profile endpoint", async () => {
    const { client, email } = await registerVerifiedUser(harness);
    const other = uniqueEmail("takeover");

    await client.post("/update-user", { name: "Renamed", email: other, emailVerified: true });
    const user = await userByEmail(email);

    expect(user).toBeDefined();
    expect(user!.email).toBe(email);
    expect(await userByEmail(other)).toBeUndefined();
  });

  it("changing email and deleting the account are not available", async () => {
    const { client, email } = await registerVerifiedUser(harness);

    const changeEmail = await client.post("/change-email", { newEmail: uniqueEmail("new") });
    const deleteUser = await client.post("/delete-user", { password: STRONG_PASSWORD });

    expect(changeEmail.status).toBeGreaterThanOrEqual(400);
    expect(deleteUser.status).toBeGreaterThanOrEqual(400);
    expect(await userByEmail(email)).toMatchObject({ email });
  });

  it("a session cookie from one user gives no access to another user's sessions", async () => {
    const alice = await registerVerifiedUser(harness);
    const bob = await registerVerifiedUser(harness);

    const list = await bob.client.get("/list-sessions");
    const aliceUser = await userByEmail(alice.email);

    expect(list.status).toBe(200);
    expect(list.raw).not.toContain(aliceUser!.id);
  });
});

describe("email delivery failures do not change the response", () => {
  class FailingMailer implements Mailer {
    attempts: EmailMessage[] = [];
    async send(message: EmailMessage): Promise<void> {
      this.attempts.push(message);
      throw new Error("SMTP connection refused");
    }
  }

  const failingAuth = () => {
    const mailer = new FailingMailer();
    // Build from the real options, swapping only the mailer.
    const target = createTestAuth(prisma);
    target.mailer.send = (message) => mailer.send(message);
    return { target, mailer };
  };

  it("sign-up answers the same whether or not the verification email could be sent", async () => {
    const { target, mailer } = failingAuth();
    const working = await harness.client().post("/sign-up/email", {
      name: "U",
      email: uniqueEmail(),
      password: STRONG_PASSWORD,
    });

    const failing = await target.client().post("/sign-up/email", {
      name: "U",
      email: uniqueEmail(),
      password: STRONG_PASSWORD,
    });

    expect(mailer.attempts).toHaveLength(1);
    expect(failing.status).toBe(working.status);
    expect(Object.keys(failing.body as object).sort()).toEqual(Object.keys(working.body as object).sort());
    expect(failing.raw).not.toMatch(/SMTP|refused/i);
  });

  it("a password-reset request answers the same when the email cannot be sent", async () => {
    const { email } = await registerVerifiedUser(harness);
    const { target, mailer } = failingAuth();
    const baseline = await harness.client().post("/request-password-reset", { email: uniqueEmail() });

    const response = await target.client().post("/request-password-reset", { email });

    expect(mailer.attempts).toHaveLength(1);
    expect(response.status).toBe(200);
    expect(response.body).toEqual(baseline.body);
  });
});

describe("client address used for rate limiting", () => {
  const PROXY_SECRET = "proxy-shared-secret-0123456789-abcdefghij";
  const limitedAuth = (clientIp: NonNullable<Parameters<typeof createTestAuth>[1]>["clientIp"] = {}) =>
    createTestAuth(prisma, {
      rateLimit: { enabled: true, rules: { "/sign-in/email": { window: 60, max: 2 } } },
      clientIp,
    });
  const attemptWith = (target: TestAuth, headers: Record<string, string>) =>
    target.client().post("/sign-in/email", { email: uniqueEmail(), password: STRONG_PASSWORD }, headers);
  const bucketCount = async (ip: string) =>
    (await pool.query<{ count: number }>(`SELECT count FROM rate_limits WHERE key = $1`, [
      `${ip}|/sign-in/email`,
    ])).rows[0]?.count;
  /** In test and development, Better Auth files unattributed requests under this address. */
  const UNATTRIBUTED = "127.0.0.1";
  const resetUnattributedBucket = () =>
    pool.query(`DELETE FROM rate_limits WHERE key = $1`, [`${UNATTRIBUTED}|/sign-in/email`]);

  it("behind a trusted proxy, forged entries in X-Forwarded-For are ignored", async () => {
    const target = limitedAuth({ trustedProxies: ["10.0.0.0/8"] });
    const realClient = randomPublicIp();
    const proxy = "10.0.0.1";

    // The proxy appends the address it saw. Whatever the attacker put in
    // front, the client is the right-most entry that is not a trusted proxy.
    const statuses: number[] = [];
    for (const forged of ["1.1.1.1", "2.2.2.2", "3.3.3.3", "4.4.4.4, 5.5.5.5"]) {
      const response = await attemptWith(target, {
        "x-forwarded-for": `${forged}, ${realClient}, ${proxy}`,
      });
      statuses.push(response.status);
    }

    expect(statuses).toEqual([401, 401, 429, 429]);
    expect(await bucketCount(realClient)).toBe(2);
    for (const forged of ["1.1.1.1", "2.2.2.2", "3.3.3.3"]) {
      expect(await bucketCount(forged)).toBeUndefined();
    }
  });

  it("a client cannot choose its address by sending NEXUS's internal header", async () => {
    const target = limitedAuth();
    const real = randomIp();
    const claimed = randomIp();

    const statuses: number[] = [];
    for (let i = 0; i < 3; i++) {
      // A different claimed address every time; the real one never changes.
      const response = await attemptWith(target, {
        "x-forwarded-for": real,
        "x-nexus-client-ip": i === 0 ? claimed : randomIp(),
      });
      statuses.push(response.status);
    }

    expect(statuses).toEqual([401, 401, 429]);
    expect(await bucketCount(real)).toBe(2);
    expect(await bucketCount(claimed)).toBeUndefined();
  });

  it("with a proxy secret, a request that bypasses the proxy cannot claim any address", async () => {
    await resetUnattributedBucket();
    const target = limitedAuth({ proxySecret: PROXY_SECRET });

    // Direct connections: every request forges a new address, and none has
    // the secret. They are all unattributed and share one bucket.
    const forged = [randomIp(), randomIp(), randomIp(), randomIp()];
    const statuses: number[] = [];
    for (const [index, ip] of forged.entries()) {
      const headers: Record<string, string> = { "x-forwarded-for": ip };
      if (index === 1) headers["x-nexus-proxy-secret"] = "a-guessed-secret-a-guessed-secret-000000";
      statuses.push((await attemptWith(target, headers)).status);
    }

    expect(statuses).toEqual([401, 401, 429, 429]);
    for (const ip of forged) expect(await bucketCount(ip)).toBeUndefined();
    expect(await bucketCount(UNATTRIBUTED)).toBe(2);
  });

  it("with a proxy secret, requests through the proxy are attributed per client", async () => {
    const target = limitedAuth({ proxySecret: PROXY_SECRET });
    const first = randomIp();
    const second = randomIp();
    const viaProxy = (ip: string) =>
      attemptWith(target, { "x-forwarded-for": ip, "x-nexus-proxy-secret": PROXY_SECRET });

    const statuses = [
      (await viaProxy(first)).status,
      (await viaProxy(first)).status,
      (await viaProxy(first)).status,
      (await viaProxy(second)).status,
    ];

    expect(statuses).toEqual([401, 401, 429, 401]);
    expect(await bucketCount(first)).toBe(2);
    expect(await bucketCount(second)).toBe(1);
  });

  it("the proxy secret is never passed on to Better Auth or stored", async () => {
    const target = limitedAuth({ proxySecret: PROXY_SECRET });
    const { client, email } = await registerVerifiedUser(target);
    await client.post("/sign-out");
    await client.post(
      "/sign-in/email",
      { email, password: STRONG_PASSWORD },
      { "x-nexus-proxy-secret": PROXY_SECRET },
    );

    const stored = await pool.query(
      `SELECT 1 FROM sessions WHERE ip_address LIKE $1 OR user_agent LIKE $1
       UNION ALL SELECT 1 FROM rate_limits WHERE key LIKE $1`,
      [`%${PROXY_SECRET}%`],
    );
    expect(stored.rowCount).toBe(0);
    expect(JSON.stringify(target.logs)).not.toContain(PROXY_SECRET);
  });

  it("without trusted proxies, a multi-entry header is not trusted at all", async () => {
    await resetUnattributedBucket();
    const target = limitedAuth();
    const forged = randomIp();

    await attemptWith(target, { "x-forwarded-for": `${forged}, ${randomIp()}` });

    expect(await bucketCount(forged)).toBeUndefined();
    expect(await bucketCount(UNATTRIBUTED)).toBe(1);
  });

  it("a malformed header is not trusted, and cannot be used to split buckets", async () => {
    await resetUnattributedBucket();
    const target = limitedAuth({ trustedProxies: ["10.0.0.0/8"] });

    const statuses: number[] = [];
    for (const value of ["203.0.113.7:443", "not-an-ip", "203.0.113.7, garbage, 10.0.0.1", "1.2.3.4.5"]) {
      statuses.push((await attemptWith(target, { "x-forwarded-for": value })).status);
    }

    expect(statuses).toEqual([401, 401, 429, 429]);
    expect(await bucketCount("203.0.113.7")).toBeUndefined();
  });

  it("only the configured header is consulted", async () => {
    const target = limitedAuth({ header: "cf-connecting-ip" });
    const real = randomIp();
    const ignored = randomIp();

    await attemptWith(target, { "cf-connecting-ip": real, "x-forwarded-for": ignored });

    expect(await bucketCount(real)).toBe(1);
    expect(await bucketCount(ignored)).toBeUndefined();
  });

  it("the resolved address, not a forged one, is recorded on the session", async () => {
    const target = createTestAuth(prisma, { clientIp: { trustedProxies: ["10.0.0.0/8"] } });
    const { client, email } = await registerVerifiedUser(target);
    await client.post("/sign-out");
    const real = randomPublicIp();

    await client.post(
      "/sign-in/email",
      { email, password: STRONG_PASSWORD },
      { "x-forwarded-for": `6.6.6.6, ${real}, 10.0.0.1`, "x-nexus-client-ip": "7.7.7.7" },
    );

    const user = await userByEmail(email);
    const sessions = await pool.query<{ ip_address: string }>(
      `SELECT ip_address FROM sessions WHERE user_id = $1`,
      [user!.id],
    );
    expect(sessions.rows).toEqual([{ ip_address: real }]);
  });

  it("DEVELOPMENT ONLY: with nothing declared, a single forwarded address is taken at face value", async () => {
    // With no trust model configured there is no way to tell a proxy-written
    // address from a client-written one. That is acceptable on a developer's
    // machine and nowhere else: in production the environment validation
    // refuses to start until a client IP source is declared (see env.test.ts).
    const target = limitedAuth();

    const statuses: number[] = [];
    for (let i = 0; i < 4; i++) {
      statuses.push((await attemptWith(target, { "x-forwarded-for": randomIp() })).status);
    }

    expect(statuses).toEqual([401, 401, 401, 401]);
  });
});

describe("verification and reset links", () => {
  it("point at NEXUS pages, not at an auth API endpoint", async () => {
    const email = uniqueEmail();
    await harness.client().post("/sign-up/email", { name: "U", email, password: STRONG_PASSWORD });
    const verification = harness.mailer.lastTo(email)!;
    const verifyUrl = new URL(/https?:\/\/\S+/.exec(verification.text)![0]);

    expect(verifyUrl.origin).toBe(harness.appUrl);
    expect(verifyUrl.pathname).toBe("/verify-email");
    expect(verification.text).not.toContain("/api/auth");
    expect(verification.html).not.toContain("/api/auth");

    // Confirm, then request a reset to inspect that email too.
    await harness.client().verifyEmail(tokenFromEmail(verification.text));
    harness.mailer.clear();
    await harness.client().post("/request-password-reset", { email });
    const reset = harness.mailer.lastTo(email)!;
    const resetUrl = new URL(/https?:\/\/\S+/.exec(reset.text)![0]);

    expect(resetUrl.origin).toBe(harness.appUrl);
    expect(resetUrl.pathname).toBe("/reset-password");
    expect(reset.html).not.toContain("/api/auth");
  });

  it("emails escape the user's name, so it cannot inject markup", async () => {
    const email = uniqueEmail();
    await harness.client().post("/sign-up/email", {
      name: '<img src=x onerror="alert(1)">',
      email,
      password: STRONG_PASSWORD,
    });

    const message = harness.mailer.lastTo(email)!;

    expect(message.html).not.toContain("<img");
    expect(message.html).toContain("&lt;img");
  });
});
