import { createHash, randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { PrismaClient } from "@/generated/prisma/client";
import { COOKIE_PREFIX, SESSION_LIFETIME_SECONDS } from "@/server/auth/options";

import {
  createTestAuth,
  createTestPrisma,
  PROD_URL,
  randomIp,
  registerVerifiedUser,
  STRONG_PASSWORD,
  tokenFromEmail,
  uniqueEmail,
  type TestAuth,
} from "./support/auth-harness";
import { createTestPool } from "./support/database";

/**
 * Stage 1 of Milestone 2: does Better Auth 1.7.28, configured exactly as
 * NEXUS configures it, work against the real NEXUS schema in PostgreSQL?
 *
 * Every request goes through the public HTTP handler, and every assertion
 * about stored data is made with raw SQL, independently of Better Auth and
 * of Prisma.
 */

const SESSION_COOKIE = `${COOKIE_PREFIX}.session_token`;
const SECURE_SESSION_COOKIE = `__Secure-${SESSION_COOKIE}`;
const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

let prisma: PrismaClient;
let pool: pg.Pool;
let harness: TestAuth;

const rows = async <T extends pg.QueryResultRow>(text: string, params: unknown[] = []) =>
  (await pool.query<T>(text, params)).rows;
const userByEmail = async (email: string) =>
  (await rows<{ id: string; email: string; email_verified: boolean }>(
    `SELECT id, email, email_verified FROM users WHERE email = $1`,
    [email.toLowerCase()],
  ))[0];
const sessionCount = async (userId: string) =>
  (await rows<{ n: number }>(`SELECT count(*)::int AS n FROM sessions WHERE user_id = $1`, [userId]))[0]!.n;

beforeAll(() => {
  prisma = createTestPrisma();
  pool = createTestPool();
  harness = createTestAuth(prisma);
});

afterAll(async () => {
  await prisma.$disconnect();
  await pool.end();
});

describe("adapter and schema", () => {
  it("Better Auth reports no schema problems or adapter errors at any point in this file", async () => {
    // Exercise at least one full flow first so the adapter has initialised.
    await registerVerifiedUser(harness);
    const problems = harness.logs.filter(
      (entry) =>
        entry.level === "error" ||
        /schema|column|table|model .* does not exist|prisma generate/i.test(entry.message),
    );
    expect(problems).toEqual([]);
  });

  it("generates UUIDv7 ids for users, accounts, sessions and verifications", async () => {
    const { email, client } = await registerVerifiedUser(harness);
    await client.post("/request-password-reset", { email });
    const user = await userByEmail(email);

    const ids = await rows<{ source: string; id: string; version: number }>(
      `SELECT 'user' AS source, id::text, uuid_extract_version(id)::int AS version FROM users WHERE id = $1
       UNION ALL SELECT 'account', id::text, uuid_extract_version(id)::int FROM accounts WHERE user_id = $1
       UNION ALL SELECT 'session', id::text, uuid_extract_version(id)::int FROM sessions WHERE user_id = $1
       UNION ALL SELECT 'verification', id::text, uuid_extract_version(id)::int FROM verifications WHERE value = $1::text`,
      [user!.id],
    );

    expect(ids.map((row) => row.source).sort()).toEqual(["account", "session", "user", "verification"]);
    for (const row of ids) {
      expect(row.version, row.source).toBe(7);
      expect(row.id, row.source).toMatch(UUID_V7);
    }
  });
});

describe("registration", () => {
  it("normalises the email to lowercase, in storage and for sign-in", async () => {
    const mixedCase = `Mixed.Case-${randomUUID().slice(0, 8)}@Example.TEST`;
    const { client } = await registerVerifiedUser(harness, { email: mixedCase });

    const stored = await rows<{ email: string }>(
      `SELECT email FROM users WHERE lower(email) = lower($1)`,
      [mixedCase],
    );
    expect(stored).toEqual([{ email: mixedCase.toLowerCase() }]);

    await client.post("/sign-out");
    const signIn = await harness.client().post("/sign-in/email", {
      email: mixedCase.toUpperCase(),
      password: STRONG_PASSWORD,
    });
    expect(signIn.status).toBe(200);
  });

  it("stores an Argon2id hash with the configured parameters, never the password", async () => {
    const { email } = await registerVerifiedUser(harness);
    const user = await userByEmail(email);
    const [account] = await rows<{ provider_id: string; account_id: string; password: string }>(
      `SELECT provider_id, account_id, password FROM accounts WHERE user_id = $1`,
      [user!.id],
    );

    expect(account).toMatchObject({ provider_id: "credential", account_id: user!.id });
    expect(account!.password).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
    expect(account!.password).not.toContain(STRONG_PASSWORD);
  });

  it("creates no session and sets no cookie before the email is verified", async () => {
    const email = uniqueEmail();
    const client = harness.client();
    const response = await client.post("/sign-up/email", {
      name: "Pending",
      email,
      password: STRONG_PASSWORD,
    });
    const user = await userByEmail(email);

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ token: null });
    expect(response.setCookies).toEqual([]);
    expect(user).toMatchObject({ email_verified: false });
    expect(await sessionCount(user!.id)).toBe(0);
  });

  it("rejects a password shorter than 12 characters without creating a user", async () => {
    const email = uniqueEmail();
    const response = await harness.client().post("/sign-up/email", {
      name: "Short",
      email,
      password: "elevenchars",
    });

    expect(response.status).toBe(400);
    expect(response.body).toMatchObject({ code: "PASSWORD_TOO_SHORT" });
    expect(await userByEmail(email)).toBeUndefined();
  });

  it("answers a duplicate registration exactly like a new one, creates nothing, and notifies the owner", async () => {
    const { email } = await registerVerifiedUser(harness);
    const original = await userByEmail(email);
    harness.mailer.clear();

    const fresh = await harness.client().post("/sign-up/email", {
      name: "New",
      email: uniqueEmail(),
      password: STRONG_PASSWORD,
    });
    const duplicate = await harness.client().post("/sign-up/email", {
      name: "Attacker",
      email,
      password: "a different password 1",
    });

    const shape = (body: unknown) => {
      const { token, user } = body as { token: unknown; user: Record<string, unknown> };
      return { token, userKeys: Object.keys(user).sort(), emailVerified: user.emailVerified };
    };
    expect(duplicate.status).toBe(fresh.status);
    expect(shape(duplicate.body)).toEqual(shape(fresh.body));
    expect(duplicate.setCookies).toEqual([]);

    expect(await rows(`SELECT id FROM users WHERE email = $1`, [email])).toHaveLength(1);
    const [account] = await rows<{ n: number }>(
      `SELECT count(*)::int AS n FROM accounts WHERE user_id = $1`,
      [original!.id],
    );
    expect(account!.n).toBe(1);
    // The original password still works: the duplicate did not overwrite it.
    const signIn = await harness.client().post("/sign-in/email", { email, password: STRONG_PASSWORD });
    expect(signIn.status).toBe(200);

    expect(harness.mailer.lastTo(email)?.subject).toMatch(/already have a NEXUS account/);
  });
});

describe("email verification", () => {
  it("is a signed token that is not stored in the database", async () => {
    const email = uniqueEmail();
    await harness.client().post("/sign-up/email", { name: "U", email, password: STRONG_PASSWORD });
    const token = tokenFromEmail(harness.mailer.lastTo(email)?.text);
    const user = await userByEmail(email);

    expect(token.split(".")).toHaveLength(3);
    expect(
      await rows(`SELECT id FROM verifications WHERE value = $1 OR identifier LIKE '%' || $2 || '%'`, [
        user!.id,
        token.slice(0, 24),
      ]),
    ).toEqual([]);
  });

  it("marks the email verified and creates one session with a cookie", async () => {
    const { client, email } = await registerVerifiedUser(harness);
    const user = await userByEmail(email);

    expect(user).toMatchObject({ email_verified: true });
    expect(await sessionCount(user!.id)).toBe(1);
    expect(client.cookies.has(SESSION_COOKIE)).toBe(true);
  });

  it("a replayed link verifies nothing further and creates no second session", async () => {
    const { email, verificationToken } = await registerVerifiedUser(harness);
    const user = await userByEmail(email);

    const stranger = harness.client();
    const replay = await stranger.verifyEmail(verificationToken);

    expect(replay.setCookies).toEqual([]);
    expect(stranger.cookies.size).toBe(0);
    expect(await sessionCount(user!.id)).toBe(1);
  });

  it("rejects a tampered token", async () => {
    const email = uniqueEmail();
    await harness.client().post("/sign-up/email", { name: "U", email, password: STRONG_PASSWORD });
    const token = tokenFromEmail(harness.mailer.lastTo(email)?.text);
    const tampered = `${token.slice(0, -4)}${token.slice(-4) === "AAAA" ? "BBBB" : "AAAA"}`;

    const response = await harness.client().verifyEmail(tampered);

    expect(response.status).toBe(401);
    expect(response.body).toMatchObject({ code: "INVALID_TOKEN" });
    expect(await userByEmail(email)).toMatchObject({ email_verified: false });
  });

  it("rejects a token signed with a different secret", async () => {
    const other = createTestAuth(prisma, { secret: "a-completely-different-secret-0123456789ab" });
    const email = uniqueEmail();
    await other.client().post("/sign-up/email", { name: "U", email, password: STRONG_PASSWORD });
    const foreignToken = tokenFromEmail(other.mailer.lastTo(email)?.text);

    const response = await harness.client().verifyEmail(foreignToken);

    expect(response.status).toBe(401);
    expect(await userByEmail(email)).toMatchObject({ email_verified: false });
  });
});

describe("email verification is not reachable over HTTP", () => {
  const pending = async () => {
    const email = uniqueEmail();
    await harness.client().post("/sign-up/email", { name: "U", email, password: STRONG_PASSWORD });
    return { email, token: tokenFromEmail(harness.mailer.lastTo(email)?.text) };
  };

  it("a GET to the auth API with a valid token is refused and verifies nothing", async () => {
    const { email, token } = await pending();
    const scanner = harness.client();

    const response = await scanner.get(`/verify-email?token=${encodeURIComponent(token)}`);

    expect(response.status).toBe(404);
    expect(response.setCookies).toEqual([]);
    expect(scanner.cookies.size).toBe(0);
    const user = await userByEmail(email);
    expect(user).toMatchObject({ email_verified: false });
    expect(await sessionCount(user!.id)).toBe(0);
  });

  it("every way of addressing the endpoint is refused", async () => {
    const { email, token } = await pending();
    const encoded = encodeURIComponent(token);
    const attempts = [
      () => harness.client().get(`/verify-email?token=${encoded}`),
      () => harness.client().get(`/verify-email/?token=${encoded}`),
      () => harness.client().get(`/verify-email?token=${encoded}&callbackURL=%2F`),
      () => harness.client().post(`/verify-email?token=${encoded}`, {}),
      () => harness.client().post("/verify-email", { token }),
      () => harness.client().get(`//verify-email?token=${encoded}`),
      () => harness.client().get(`/VERIFY-EMAIL?token=${encoded}`),
      () => harness.client().get(`/verify-email%2F?token=${encoded}`),
    ];

    for (const [index, attempt] of attempts.entries()) {
      const response = await attempt();
      expect(response.status, `attempt ${index}`).toBeGreaterThanOrEqual(400);
      expect(response.setCookies, `attempt ${index}`).toEqual([]);
    }
    expect(await userByEmail(email)).toMatchObject({ email_verified: false });
  });

  it("the token still works afterwards through the server-side confirmation", async () => {
    const { email, token } = await pending();
    await harness.client().get(`/verify-email?token=${encodeURIComponent(token)}`);

    const user = harness.client();
    const response = await user.verifyEmail(token);

    expect(response.status).toBe(200);
    expect(await userByEmail(email)).toMatchObject({ email_verified: true });
    expect(user.cookies.has(SESSION_COOKIE)).toBe(true);
  });

  it("the other auth routes are unaffected", async () => {
    const response = await harness.client().get("/get-session");
    expect(response.status).toBe(200);
  });
});

describe("sign-in", () => {
  it("creates a session row carrying the client's IP and user agent", async () => {
    const { email, client } = await registerVerifiedUser(harness);
    await client.post("/sign-out");
    const user = await userByEmail(email);

    const device = harness.client();
    device.ip = "203.0.113.7";
    device.userAgent = "NexusTest/1.0";
    const response = await device.post("/sign-in/email", { email, password: STRONG_PASSWORD });

    expect(response.status).toBe(200);
    const sessions = await rows<{ ip_address: string; user_agent: string; ttl: number }>(
      `SELECT ip_address, user_agent,
              round(extract(epoch FROM (expires_at - created_at)))::int AS ttl
         FROM sessions WHERE user_id = $1`,
      [user!.id],
    );
    expect(sessions).toEqual([
      { ip_address: "203.0.113.7", user_agent: "NexusTest/1.0", ttl: SESSION_LIFETIME_SECONDS },
    ]);
  });

  it("gives the same answer for a wrong password and an unknown email", async () => {
    const { email } = await registerVerifiedUser(harness);

    const wrongPassword = await harness.client().post("/sign-in/email", { email, password: "wrong password 123" });
    const unknownEmail = await harness.client().post("/sign-in/email", {
      email: uniqueEmail("nobody"),
      password: STRONG_PASSWORD,
    });

    expect(wrongPassword.status).toBe(401);
    expect(unknownEmail.status).toBe(401);
    expect(wrongPassword.body).toEqual(unknownEmail.body);
    expect(wrongPassword.body).toMatchObject({ code: "INVALID_EMAIL_OR_PASSWORD" });
    expect(wrongPassword.setCookies).toEqual([]);
  });

  it("refuses an unverified account, and only reveals that when the password is correct", async () => {
    const email = uniqueEmail();
    await harness.client().post("/sign-up/email", { name: "U", email, password: STRONG_PASSWORD });
    const user = await userByEmail(email);

    const correct = await harness.client().post("/sign-in/email", { email, password: STRONG_PASSWORD });
    const wrong = await harness.client().post("/sign-in/email", { email, password: "wrong password 123" });

    expect(correct.status).toBe(403);
    expect(correct.body).toMatchObject({ code: "EMAIL_NOT_VERIFIED" });
    expect(correct.setCookies).toEqual([]);
    expect(wrong.status).toBe(401);
    expect(wrong.body).toMatchObject({ code: "INVALID_EMAIL_OR_PASSWORD" });
    expect(await sessionCount(user!.id)).toBe(0);
  });
});

describe("sessions", () => {
  it("retrieves the session and user for a valid cookie, without sensitive fields", async () => {
    const { client, email } = await registerVerifiedUser(harness);

    const response = await client.get("/get-session");
    const body = response.body as { session: Record<string, unknown>; user: Record<string, unknown> };

    expect(response.status).toBe(200);
    expect(body.user).toMatchObject({ email, emailVerified: true });
    expect(body.session.userId).toBe(body.user.id);
    expect(response.raw).not.toMatch(/argon2|password/i);
  });

  it("returns no session without a cookie, with a forged cookie, or with a bad signature", async () => {
    const { client } = await registerVerifiedUser(harness);
    const real = client.cookies.get(SESSION_COOKIE)!;
    const [token] = decodeURIComponent(real).split(".");

    const none = await harness.client().get("/get-session");
    const forged = await harness.client().get("/get-session", {
      cookie: `${SESSION_COOKIE}=${randomUUID()}.${"A".repeat(43)}%3D`,
    });
    // The right token from the database, but without a valid signature.
    const unsigned = await harness.client().get("/get-session", {
      cookie: `${SESSION_COOKIE}=${token}.${"A".repeat(43)}%3D`,
    });

    for (const response of [none, forged, unsigned]) {
      expect(response.status).toBe(200);
      expect(response.body).toBeNull();
    }
  });

  it("stores the session token unhashed (documented limitation)", async () => {
    const { client, email } = await registerVerifiedUser(harness);
    const user = await userByEmail(email);
    const [session] = await rows<{ token: string }>(
      `SELECT token FROM sessions WHERE user_id = $1`,
      [user!.id],
    );

    expect(session!.token).toBe(client.sessionToken(SESSION_COOKIE));
  });

  it("treats a session past its expiry as signed out", async () => {
    const { client, email } = await registerVerifiedUser(harness);
    const user = await userByEmail(email);
    expect((await client.get("/get-session")).body).not.toBeNull();

    await pool.query(`UPDATE sessions SET expires_at = now() - interval '1 second' WHERE user_id = $1`, [user!.id]);

    expect((await client.get("/get-session")).body).toBeNull();
  });

  it("sign-out deletes the session row and clears the cookie; the old cookie stops working", async () => {
    const { client, email } = await registerVerifiedUser(harness);
    const user = await userByEmail(email);
    const stolenCookie = client.cookieHeader;

    const response = await client.post("/sign-out");

    expect(response.status).toBe(200);
    expect(await sessionCount(user!.id)).toBe(0);
    expect(client.cookies.has(SESSION_COOKIE)).toBe(false);
    const reuse = await harness.client().get("/get-session", { cookie: stolenCookie });
    expect(reuse.body).toBeNull();
  });

  it("lists a user's sessions and revokes one of them immediately", async () => {
    const { client: laptop, email } = await registerVerifiedUser(harness);
    const user = await userByEmail(email);
    const phone = harness.client();
    await phone.post("/sign-in/email", { email, password: STRONG_PASSWORD });

    const list = await laptop.get("/list-sessions");
    expect(list.body).toHaveLength(2);

    const revoke = await laptop.post("/revoke-session", { token: phone.sessionToken(SESSION_COOKIE) });

    expect(revoke.status).toBe(200);
    expect(await sessionCount(user!.id)).toBe(1);
    expect((await phone.get("/get-session")).body).toBeNull();
    expect((await laptop.get("/get-session")).body).not.toBeNull();
  });

  it("cannot revoke another user's session", async () => {
    const victim = await registerVerifiedUser(harness);
    const attacker = await registerVerifiedUser(harness);

    await attacker.client.post("/revoke-session", { token: victim.client.sessionToken(SESSION_COOKIE) });

    expect((await victim.client.get("/get-session")).body).not.toBeNull();
  });

  it("revoke-other-sessions keeps the current device and signs out the rest", async () => {
    const { client: laptop, email } = await registerVerifiedUser(harness);
    const user = await userByEmail(email);
    const phone = harness.client();
    const tablet = harness.client();
    await phone.post("/sign-in/email", { email, password: STRONG_PASSWORD });
    await tablet.post("/sign-in/email", { email, password: STRONG_PASSWORD });
    expect(await sessionCount(user!.id)).toBe(3);

    await laptop.post("/revoke-other-sessions");

    expect(await sessionCount(user!.id)).toBe(1);
    expect((await laptop.get("/get-session")).body).not.toBeNull();
    expect((await phone.get("/get-session")).body).toBeNull();
    expect((await tablet.get("/get-session")).body).toBeNull();
  });
});

describe("password reset", () => {
  const requestReset = async (email: string) => {
    harness.mailer.clear();
    const response = await harness.client().post("/request-password-reset", { email });
    return { response, token: () => tokenFromEmail(harness.mailer.lastTo(email)?.text) };
  };

  it("answers identically for an existing and a nonexistent email, and only emails the former", async () => {
    const { email } = await registerVerifiedUser(harness);
    const ghost = uniqueEmail("ghost");

    const known = await requestReset(email);
    const knownMail = harness.mailer.lastTo(email);
    const unknown = await requestReset(ghost);

    expect(known.response.status).toBe(200);
    expect(unknown.response.status).toBe(200);
    expect(unknown.response.body).toEqual(known.response.body);
    expect(knownMail?.subject).toMatch(/Reset your NEXUS password/);
    expect(harness.mailer.lastTo(ghost)).toBeUndefined();
  });

  it("stores only a SHA-256 digest of the token, valid for one hour", async () => {
    const { email } = await registerVerifiedUser(harness);
    const user = await userByEmail(email);
    const token = (await requestReset(email)).token();

    const stored = await rows<{ identifier: string; value: string; ttl: number }>(
      `SELECT identifier, value, round(extract(epoch FROM (expires_at - created_at)))::int AS ttl
         FROM verifications WHERE value = $1`,
      [user!.id],
    );
    const digest = createHash("sha256").update(`reset-password:${token}`).digest("base64url");

    expect(stored).toEqual([{ identifier: digest, value: user!.id, ttl: 3600 }]);
    expect(JSON.stringify(stored)).not.toContain(token);
  });

  it("sets the new password, revokes every session, consumes the token and notifies the user", async () => {
    const { client: laptop, email } = await registerVerifiedUser(harness);
    const user = await userByEmail(email);
    const phone = harness.client();
    await phone.post("/sign-in/email", { email, password: STRONG_PASSWORD });
    expect(await sessionCount(user!.id)).toBe(2);
    const token = (await requestReset(email)).token();
    harness.mailer.clear();

    const newPassword = "a brand new passphrase 9";
    const reset = await harness.client().post("/reset-password", { token, newPassword });

    expect(reset.status).toBe(200);
    expect(await sessionCount(user!.id)).toBe(0);
    expect((await laptop.get("/get-session")).body).toBeNull();
    expect((await phone.get("/get-session")).body).toBeNull();
    expect(await rows(`SELECT id FROM verifications WHERE value = $1`, [user!.id])).toEqual([]);
    expect(harness.mailer.lastTo(email)?.subject).toMatch(/password was changed/);

    const oldPassword = await harness.client().post("/sign-in/email", { email, password: STRONG_PASSWORD });
    const withNew = await harness.client().post("/sign-in/email", { email, password: newPassword });
    expect(oldPassword.status).toBe(401);
    expect(withNew.status).toBe(200);
  });

  it("rejects a reused token", async () => {
    const { email } = await registerVerifiedUser(harness);
    const token = (await requestReset(email)).token();
    await harness.client().post("/reset-password", { token, newPassword: "first new passphrase 1" });

    const replay = await harness.client().post("/reset-password", { token, newPassword: "second new passphrase 2" });

    expect(replay.status).toBe(400);
    expect(replay.body).toMatchObject({ code: "INVALID_TOKEN" });
    const signIn = await harness.client().post("/sign-in/email", { email, password: "second new passphrase 2" });
    expect(signIn.status).toBe(401);
  });

  it("rejects an expired token and leaves the password unchanged", async () => {
    const { email } = await registerVerifiedUser(harness);
    const user = await userByEmail(email);
    const token = (await requestReset(email)).token();
    await pool.query(`UPDATE verifications SET expires_at = now() - interval '1 second' WHERE value = $1`, [user!.id]);

    const response = await harness.client().post("/reset-password", { token, newPassword: "never applied passphrase" });

    expect(response.status).toBe(400);
    expect(response.body).toMatchObject({ code: "INVALID_TOKEN" });
    const signIn = await harness.client().post("/sign-in/email", { email, password: STRONG_PASSWORD });
    expect(signIn.status).toBe(200);
  });

  it("rejects an unknown token with the same error as an expired one", async () => {
    const response = await harness.client().post("/reset-password", {
      token: randomUUID().replaceAll("-", ""),
      newPassword: "never applied passphrase",
    });

    expect(response.status).toBe(400);
    expect(response.body).toMatchObject({ code: "INVALID_TOKEN" });
  });

  it("enforces the password policy on the new password without consuming the token", async () => {
    const { email } = await registerVerifiedUser(harness);
    const token = (await requestReset(email)).token();

    const tooShort = await harness.client().post("/reset-password", { token, newPassword: "short" });
    const valid = await harness.client().post("/reset-password", { token, newPassword: "long enough passphrase" });

    expect(tooShort.status).toBe(400);
    expect(tooShort.body).toMatchObject({ code: "PASSWORD_TOO_SHORT" });
    expect(valid.status).toBe(200);
  });
});

describe("password reset is transactional", () => {
  /** Wraps the client so every write to `accounts` fails while `armed` is true. */
  const withFailingAccountWrites = () => {
    const fault = { armed: false };
    const faulty = prisma.$extends({
      query: {
        account: {
          async $allOperations({ operation, args, query }) {
            if (fault.armed && /^(update|upsert)/.test(operation)) {
              throw new Error("injected failure while writing the password");
            }
            return query(args);
          },
        },
      },
    }) as unknown as PrismaClient;
    return { fault, faulty };
  };

  const prepare = async (target: TestAuth) => {
    const { email } = await registerVerifiedUser(target);
    const user = await userByEmail(email);
    await target.client().post("/sign-in/email", { email, password: STRONG_PASSWORD });
    target.mailer.clear();
    await target.client().post("/request-password-reset", { email });
    const token = tokenFromEmail(target.mailer.lastTo(email)?.text);
    const before = {
      sessions: await sessionCount(user!.id),
      tokens: (await rows(`SELECT id FROM verifications WHERE value = $1`, [user!.id])).length,
      hash: (await rows<{ password: string }>(`SELECT password FROM accounts WHERE user_id = $1`, [user!.id]))[0]!.password,
    };
    const after = async () => ({
      sessions: await sessionCount(user!.id),
      tokens: (await rows(`SELECT id FROM verifications WHERE value = $1`, [user!.id])).length,
      hash: (await rows<{ password: string }>(`SELECT password FROM accounts WHERE user_id = $1`, [user!.id]))[0]!.password,
    });
    return { email, token, before, after };
  };

  it("when the password write fails, the token is not consumed and no session is revoked", async () => {
    const { fault, faulty } = withFailingAccountWrites();
    const target = createTestAuth(faulty);
    const { email, token, before, after } = await prepare(target);
    expect(before).toMatchObject({ sessions: 2, tokens: 1 });

    fault.armed = true;
    const failed = await target.client().post("/reset-password", { token, newPassword: "never applied passphrase" });
    fault.armed = false;

    expect(failed.status).toBeGreaterThanOrEqual(500);
    // Nothing leaks about the failure.
    expect(failed.raw).not.toMatch(/injected|prisma|account/i);
    expect(await after()).toEqual(before);

    // The same token still works once the fault is gone: the user can retry.
    const retry = await target.client().post("/reset-password", { token, newPassword: "applied on the retry 1" });
    expect(retry.status).toBe(200);
    expect((await after()).sessions).toBe(0);
    const signIn = await target.client().post("/sign-in/email", { email, password: "applied on the retry 1" });
    expect(signIn.status).toBe(200);
  });

  it("contrast: with the adapter's transaction option off, the same failure burns the token and the sessions", async () => {
    const { fault, faulty } = withFailingAccountWrites();
    const target = createTestAuth(faulty, { transactional: false });
    const { token, before, after } = await prepare(target);

    fault.armed = true;
    await target.client().post("/reset-password", { token, newPassword: "never applied passphrase" });
    fault.armed = false;

    // This is the behaviour `transaction: true` exists to prevent.
    expect(await after()).toEqual({ sessions: 0, tokens: 0, hash: before.hash });
  });
});

describe("password change", () => {
  it("always revokes other sessions, even when the client omits the flag or sends false", async () => {
    for (const flag of [undefined, false]) {
      const { client: laptop, email } = await registerVerifiedUser(harness);
      const user = await userByEmail(email);
      const phone = harness.client();
      await phone.post("/sign-in/email", { email, password: STRONG_PASSWORD });

      const response = await laptop.post("/change-password", {
        currentPassword: STRONG_PASSWORD,
        newPassword: "changed passphrase 123",
        ...(flag === undefined ? {} : { revokeOtherSessions: flag }),
      });

      expect(response.status, `flag=${flag}`).toBe(200);
      expect(await sessionCount(user!.id), `flag=${flag}`).toBe(1);
      expect((await phone.get("/get-session")).body, `flag=${flag}`).toBeNull();
      // The device that changed the password stays signed in, on a new session.
      expect((await laptop.get("/get-session")).body, `flag=${flag}`).not.toBeNull();
    }
  });

  it("requires the current password", async () => {
    const { client, email } = await registerVerifiedUser(harness);

    const response = await client.post("/change-password", {
      currentPassword: "not the current one 1",
      newPassword: "changed passphrase 123",
    });

    expect(response.status).toBe(400);
    expect(response.body).toMatchObject({ code: "INVALID_PASSWORD" });
    const signIn = await harness.client().post("/sign-in/email", { email, password: STRONG_PASSWORD });
    expect(signIn.status).toBe(200);
  });

  it("requires a session", async () => {
    const response = await harness.client().post("/change-password", {
      currentPassword: STRONG_PASSWORD,
      newPassword: "changed passphrase 123",
    });
    expect(response.status).toBe(401);
  });
});

describe("cookies", () => {
  const attributesOf = (cookie: string) =>
    cookie.split(";").slice(1).map((part) => part.trim().toLowerCase()).sort();

  it("development (http): HttpOnly, SameSite=Lax, Path=/, 7 days, not Secure", async () => {
    const { client } = await registerVerifiedUser(harness);
    await client.post("/sign-out");
    const response = await client.post("/sign-in/email", { email: uniqueEmail(), password: "x".repeat(12) });
    expect(response.setCookies).toEqual([]); // failed sign-in sets nothing

    const user = await registerVerifiedUser(harness);
    await user.client.post("/sign-out");
    const signIn = await user.client.post("/sign-in/email", { email: user.email, password: STRONG_PASSWORD });
    const cookie = signIn.setCookies.find((value) => value.startsWith(`${SESSION_COOKIE}=`));

    expect(cookie, "session cookie").toBeDefined();
    expect(attributesOf(cookie!)).toEqual(
      ["httponly", `max-age=${SESSION_LIFETIME_SECONDS}`, "path=/", "samesite=lax"].sort(),
    );
    expect(signIn.setCookies.some((value) => value.startsWith("__Secure-"))).toBe(false);
  });

  it("production (https): the same plus Secure, under the __Secure- name prefix", async () => {
    const production = createTestAuth(prisma, { appUrl: PROD_URL });
    const user = await registerVerifiedUser(production);
    await user.client.post("/sign-out");
    const signIn = await user.client.post("/sign-in/email", { email: user.email, password: STRONG_PASSWORD });
    const cookie = signIn.setCookies.find((value) => value.startsWith(`${SECURE_SESSION_COOKIE}=`));

    expect(cookie, "secure session cookie").toBeDefined();
    expect(attributesOf(cookie!)).toEqual(
      ["httponly", `max-age=${SESSION_LIFETIME_SECONDS}`, "path=/", "samesite=lax", "secure"].sort(),
    );
    // No cookie of any kind is issued without Secure in production.
    for (const value of signIn.setCookies) expect(value.toLowerCase()).toContain("secure");
    expect((await user.client.get("/get-session")).body).not.toBeNull();
  });

  it("a development cookie is not accepted by the production configuration", async () => {
    const { client } = await registerVerifiedUser(harness);
    const production = createTestAuth(prisma, { appUrl: PROD_URL });

    const response = await production.client().get("/get-session", { cookie: client.cookieHeader });

    expect(response.body).toBeNull();
  });

  it("the cookie holds only the token and its signature, no user data", async () => {
    const { client, email } = await registerVerifiedUser(harness);
    const value = decodeURIComponent(client.cookies.get(SESSION_COOKIE)!);

    expect(value.split(".")).toHaveLength(2);
    expect(value).not.toContain(email);
    expect([...client.cookies.keys()]).toEqual([SESSION_COOKIE]);
  });
});

describe("request origin", () => {
  it("rejects a state-changing request carrying a session cookie from another origin", async () => {
    const { client, email } = await registerVerifiedUser(harness);
    const user = await userByEmail(email);

    const response = await client.post("/sign-out", {}, { origin: "https://evil.example" });

    expect(response.status).toBe(403);
    expect(response.body).toMatchObject({ code: "INVALID_ORIGIN" });
    expect(await sessionCount(user!.id)).toBe(1);
  });

  it("rejects a cookie-bearing POST that declares no origin at all", async () => {
    const { client, email } = await registerVerifiedUser(harness);
    const user = await userByEmail(email);

    const response = await client.post("/sign-out", {}, { origin: "" });

    expect(response.status).toBe(403);
    expect(await sessionCount(user!.id)).toBe(1);
  });

  it("rejects a cross-site sign-in attempt even without a cookie (login CSRF)", async () => {
    const { email, client } = await registerVerifiedUser(harness);
    await client.post("/sign-out");

    const response = await harness.client().post(
      "/sign-in/email",
      { email, password: STRONG_PASSWORD },
      { origin: "https://evil.example" },
    );

    expect(response.status).toBe(403);
    expect(response.setCookies).toEqual([]);
  });

  it("accepts the same requests from the application's own origin", async () => {
    const { client, email } = await registerVerifiedUser(harness);
    const user = await userByEmail(email);

    const response = await client.post("/sign-out");

    expect(response.status).toBe(200);
    expect(await sessionCount(user!.id)).toBe(0);
  });
});

describe("database-backed rate limiting", () => {
  const limited = () =>
    createTestAuth(prisma, {
      rateLimit: { enabled: true, rules: { "/sign-in/email": { window: 60, max: 3 } } },
    });
  const attempt = (client: ReturnType<TestAuth["client"]>) =>
    client.post("/sign-in/email", { email: uniqueEmail("nobody"), password: STRONG_PASSWORD });
  const bucket = async (ip: string) =>
    (await rows<{ id: string; key: string; count: number; last_request: string; version: number }>(
      `SELECT id::text, key, count, last_request::text, uuid_extract_version(id)::int AS version
         FROM rate_limits WHERE key = $1`,
      [`${ip}|/sign-in/email`],
    ))[0];

  it("allows requests up to the limit, then answers 429 with a retry hint and no detail", async () => {
    const client = limited().client();

    const statuses: number[] = [];
    for (let i = 0; i < 3; i++) statuses.push((await attempt(client)).status);
    const blocked = await attempt(client);

    expect(statuses).toEqual([401, 401, 401]);
    expect(blocked.status).toBe(429);
    expect(blocked.body).toEqual({ message: "Too many requests. Please try again later." });
    const retryAfter = Number(blocked.headers.get("x-retry-after"));
    expect(retryAfter).toBeGreaterThan(0);
    expect(retryAfter).toBeLessThanOrEqual(60);
  });

  it("keeps the counter in the rate_limits table: UUIDv7 id, key, count, bigint timestamp", async () => {
    const client = limited().client();
    const startedAt = Date.now();
    for (let i = 0; i < 2; i++) await attempt(client);

    const row = await bucket(client.ip);

    expect(row).toMatchObject({ key: `${client.ip}|/sign-in/email`, count: 2, version: 7 });
    const lastRequest = Number(row!.last_request);
    expect(lastRequest).toBeGreaterThanOrEqual(startedAt);
    expect(lastRequest).toBeLessThanOrEqual(Date.now());
    // Epoch milliseconds exceed a 32-bit integer: this is why the column is bigint.
    expect(lastRequest).toBeGreaterThan(2 ** 31);
  });

  it("does not count beyond the limit while blocked", async () => {
    const client = limited().client();
    for (let i = 0; i < 6; i++) await attempt(client);

    expect((await bucket(client.ip))!.count).toBe(3);
  });

  it("limits each client IP independently", async () => {
    const auth = limited();
    const first = auth.client();
    const second = auth.client();
    for (let i = 0; i < 4; i++) await attempt(first);

    expect((await attempt(first)).status).toBe(429);
    expect((await attempt(second)).status).toBe(401);
  });

  it("limits each path independently", async () => {
    const client = limited().client();
    for (let i = 0; i < 4; i++) await attempt(client);

    const otherPath = await client.get("/get-session");

    expect(otherPath.status).toBe(200);
  });

  it("is shared between application instances, because the state is in PostgreSQL", async () => {
    const ip = randomIp();
    const instanceA = limited().client();
    const instanceB = limited().client();
    instanceA.ip = ip;
    instanceB.ip = ip;

    await attempt(instanceA);
    await attempt(instanceA);
    await attempt(instanceB);
    const blockedOnB = await attempt(instanceB);
    const blockedOnA = await attempt(instanceA);

    expect(blockedOnB.status).toBe(429);
    expect(blockedOnA.status).toBe(429);
  });

  it("admits exactly the limit when requests arrive concurrently", async () => {
    const auth = limited();
    const ip = randomIp();
    const clients = Array.from({ length: 12 }, () => {
      const client = auth.client();
      client.ip = ip;
      return client;
    });

    const statuses = (await Promise.all(clients.map(attempt))).map((response) => response.status);

    expect(statuses.filter((status) => status === 401)).toHaveLength(3);
    expect(statuses.filter((status) => status === 429)).toHaveLength(9);
    expect((await bucket(ip))!.count).toBe(3);
  });

  it("opens a new window once the previous one has elapsed", async () => {
    const client = limited().client();
    for (let i = 0; i < 4; i++) await attempt(client);
    expect((await attempt(client)).status).toBe(429);

    // Age the bucket past its 60-second window instead of sleeping.
    await pool.query(`UPDATE rate_limits SET last_request = last_request - 61000 WHERE key = $1`, [
      `${client.ip}|/sign-in/email`,
    ]);

    expect((await attempt(client)).status).toBe(401);
    expect((await bucket(client.ip))!.count).toBe(1);
  });

  it("blocks a correct password too once the limit is reached", async () => {
    const auth = limited();
    const { email, client } = await registerVerifiedUser(auth);
    await client.post("/sign-out");
    const attacker = auth.client();
    for (let i = 0; i < 3; i++) await attacker.post("/sign-in/email", { email, password: "wrong password 123" });

    const correct = await attacker.post("/sign-in/email", { email, password: STRONG_PASSWORD });

    expect(correct.status).toBe(429);
    expect(correct.setCookies).toEqual([]);
  });

  it("applies the production limit of 5 sign-in attempts per minute by default", async () => {
    const client = createTestAuth(prisma, { rateLimit: { enabled: true } }).client();

    const statuses: number[] = [];
    for (let i = 0; i < 6; i++) statuses.push((await attempt(client)).status);

    expect(statuses).toEqual([401, 401, 401, 401, 401, 429]);
  });

  it("falls back to one shared local bucket in development and test when no client IP is forwarded", async () => {
    // Documents the fallback: without a forwarded IP the limiter still works,
    // keyed on a single local address in development and test.
    const client = limited().client();
    const noIp = { "x-forwarded-for": "" };
    await pool.query(`DELETE FROM rate_limits WHERE key LIKE '127.0.0.1|/sign-in/email'`);

    const statuses: number[] = [];
    for (let i = 0; i < 4; i++) {
      statuses.push(
        (await client.post("/sign-in/email", { email: uniqueEmail(), password: STRONG_PASSWORD }, noIp)).status,
      );
    }

    expect(statuses).toEqual([401, 401, 401, 429]);
  });
});
