import { randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createClientIpResolver } from "@/server/auth/client-ip";
import { db } from "@/server/db/client";
import { leaveOrganization, transferOwnership } from "@/server/organizations/members";
import {
  INVITATION_SENDS_PER_USER,
  invitationSendKey,
  ORGANIZATION_CREATION_PER_IP,
  ORGANIZATIONS_PER_USER_PER_DAY,
} from "@/server/organizations/limits";
import {
  createOrganization,
  createOrganizationForClient,
  deleteOrganization,
} from "@/server/organizations/organizations";
import { consumeRateLimit, rateLimitKey } from "@/server/security/rate-limit";

import { createTestPool } from "./support/database";
import { addMember, contextFor, createUser, expectDomainError, outcomes } from "./support/tenancy";

/** Milestone 4, Part B: limits on creating organizations, and the limiter itself. */

let pool: pg.Pool;
beforeAll(() => {
  pool = createTestPool();
});
afterAll(async () => {
  await pool.end();
  await db().$disconnect();
});

const HOUR = 60 * 60 * 1000;
const freshSlug = () => `org-${randomUUID().replaceAll("-", "").slice(0, 12)}`;
const freshKey = () => `test:${randomUUID()}|/action`;
const create = (userId: string, now?: Date) =>
  createOrganization(userId, { name: "Limit Test", slug: freshSlug() }, now ? { now } : {});
const organizationsOf = (userId: string) => db().organizationMember.count({ where: { userId, role: "OWNER" } });

describe("consumeRateLimit", () => {
  const rule = { window: 60, max: 3 };

  it("admits requests up to the limit, then refuses and says how long to wait", async () => {
    const key = freshKey();
    const start = Date.now();

    for (let request = 1; request <= 3; request++) {
      expect(await consumeRateLimit(key, rule, start + request)).toEqual({ allowed: true, retryAfterSeconds: 0 });
    }
    const refused = await consumeRateLimit(key, rule, start + 20_000);

    expect(refused.allowed).toBe(false);
    expect(refused.retryAfterSeconds).toBe(41);
  });

  it("stays refused for the whole window however often it is retried, then starts afresh", async () => {
    const key = freshKey();
    const start = Date.now();
    for (let request = 0; request < 3; request++) await consumeRateLimit(key, rule, start);

    // Retrying does not push the window out, and does not let anything through.
    for (const offset of [1_000, 30_000, 59_000]) {
      expect((await consumeRateLimit(key, rule, start + offset)).allowed).toBe(false);
    }
    expect((await consumeRateLimit(key, rule, start + 61_000)).allowed).toBe(true);
  });

  it("is atomic: of fifty simultaneous requests exactly the limit are admitted", async () => {
    const key = freshKey();
    const decisions = await Promise.all(Array.from({ length: 50 }, () => consumeRateLimit(key, { window: 60, max: 10 })));

    expect(decisions.filter((decision) => decision.allowed)).toHaveLength(10);
    const [row] = await db().rateLimit.findMany({ where: { key } });
    expect(row?.count).toBe(50);
  });

  it("keeps keys apart, and gives every unattributed client the same bucket", async () => {
    const [a, b] = [rateLimitKey("203.0.113.7", "/x"), rateLimitKey("203.0.113.8", "/x")];
    expect(a).not.toBe(b);
    expect(rateLimitKey("203.0.113.7", "/y")).not.toBe(a);
    expect(rateLimitKey(null, "/x")).toBe("unattributed|/x");
    expect(invitationSendKey("u1")).not.toBe(invitationSendKey("u2"));

    const [first, second] = [freshKey(), freshKey()];
    for (let request = 0; request < 4; request++) await consumeRateLimit(first, rule);
    expect((await consumeRateLimit(second, rule)).allowed).toBe(true);
  });

  it("the configured windows fit inside what the shared table retains", () => {
    // Better Auth prunes rows older than its longest window (600 seconds).
    expect(ORGANIZATION_CREATION_PER_IP.window).toBeLessThanOrEqual(600);
    expect(INVITATION_SENDS_PER_USER.window).toBeLessThanOrEqual(600);
  });
});

describe("organizations per user per day", () => {
  it("allows the daily number, then refuses with a generic reason", async () => {
    const user = await createUser();

    for (let created = 0; created < ORGANIZATIONS_PER_USER_PER_DAY; created++) await create(user.id);
    const error: unknown = await create(user.id).catch((caught: unknown) => caught);

    await expectDomainError(Promise.reject(error), "rate_limited", "rate_limited");
    expect(await organizationsOf(user.id)).toBe(ORGANIZATIONS_PER_USER_PER_DAY);
    // Nothing about counts, windows or other users in the error.
    expect((error as Error).message).toBe("rate_limited: rate_limited");
  });

  it("is not a lockout: the user's existing organizations and other users are unaffected", async () => {
    const [user, other] = await Promise.all([createUser(), createUser()]);
    const slugs: string[] = [];
    for (let created = 0; created < ORGANIZATIONS_PER_USER_PER_DAY; created++) slugs.push((await create(user.id)).slug);
    await expectDomainError(create(user.id), "rate_limited", "rate_limited");

    await expect(contextFor(user, slugs[0]!)).resolves.toMatchObject({ role: "OWNER" });
    await expect(create(other.id)).resolves.toBeDefined();
  });

  it("deleting organizations does not give the allowance back", async () => {
    const user = await createUser();
    for (let created = 0; created < ORGANIZATIONS_PER_USER_PER_DAY; created++) {
      const { slug } = await create(user.id);
      await deleteOrganization(await contextFor(user, slug), slug);
    }

    await expectDomainError(create(user.id), "rate_limited", "rate_limited");
  });

  it("handing an organization to someone else and leaving does not give it back either", async () => {
    const user = await createUser();
    for (let created = 0; created < ORGANIZATIONS_PER_USER_PER_DAY; created++) {
      const { slug } = await create(user.id);
      const organization = await db().organization.findUniqueOrThrow({ where: { slug } });
      const heir = await addMember(organization.id, "ADMIN");
      await transferOwnership(await contextFor(user, slug), heir.memberId);
      await leaveOrganization(await contextFor(user, slug));
    }

    await expectDomainError(create(user.id), "rate_limited", "rate_limited");
  });

  it("refused attempts (a taken or invalid address) do not use the allowance up", async () => {
    const user = await createUser();
    const taken = (await create(user.id)).slug;

    for (let attempt = 0; attempt < 10; attempt++) {
      await expectDomainError(createOrganization(user.id, { name: "Dup", slug: taken }), "conflict", "slug_taken");
      await expectDomainError(createOrganization(user.id, { name: "Bad", slug: "api" }), "invalid", "slug_reserved");
    }
    for (let created = 1; created < ORGANIZATIONS_PER_USER_PER_DAY; created++) await create(user.id);

    expect(await organizationsOf(user.id)).toBe(ORGANIZATIONS_PER_USER_PER_DAY);
  });

  it("the window is a rolling 24 hours", async () => {
    const user = await createUser();
    for (let created = 0; created < ORGANIZATIONS_PER_USER_PER_DAY; created++) await create(user.id);

    await expectDomainError(create(user.id, new Date(Date.now() + 23 * HOUR)), "rate_limited", "rate_limited");
    await expect(create(user.id, new Date(Date.now() + 25 * HOUR))).resolves.toBeDefined();
  });

  it("cannot be raced: of twelve simultaneous creations exactly the daily number succeed", async () => {
    for (let round = 0; round < 3; round++) {
      const user = await createUser();

      // As from twelve sessions at once: the service is given only the user id.
      const results = await outcomes(Array.from({ length: 12 }, () => create(user.id)));

      expect(results.filter((result) => result === "ok"), `round ${round}: ${results}`).toHaveLength(
        ORGANIZATIONS_PER_USER_PER_DAY,
      );
      expect(results.filter((result) => result !== "ok")).toEqual(
        Array(12 - ORGANIZATIONS_PER_USER_PER_DAY).fill("rate_limited"),
      );
      expect(await organizationsOf(user.id)).toBe(ORGANIZATIONS_PER_USER_PER_DAY);
    }
  }, 60_000);

  it("every organization created at the limit still has its owner", async () => {
    const orphans = await db().$queryRaw<{ id: string }[]>`
      SELECT o.id FROM organizations o
       WHERE o.deleted_at IS NULL
         AND NOT EXISTS (SELECT 1 FROM organization_members m
                          WHERE m.organization_id = o.id AND m.role = 'OWNER' AND m.status = 'ACTIVE')`;
    expect(orphans).toEqual([]);
  });
});

describe("organization creation attempts per client address", () => {
  const LIMIT = ORGANIZATION_CREATION_PER_IP.max;
  /** An address no other test uses (documentation range, RFC 3849). */
  const freshAddress = () => `2001:db8::${randomUUID().slice(0, 4)}:${randomUUID().slice(0, 4)}`;
  const attempt = (userId: string, address: string | null, slug = freshSlug(), now?: Date) =>
    createOrganizationForClient(userId, { name: "Address Test", slug }, address, now ? { now } : {});
  const counted = async (address: string | null) =>
    (await db().rateLimit.findUnique({ where: { key: `${address ?? "unattributed"}|/organizations/create` } }))?.count ?? 0;
  const users = (count: number) => Promise.all(Array.from({ length: count }, () => createUser()));

  it("the configured limit is ten attempts in ten minutes", () => {
    expect(ORGANIZATION_CREATION_PER_IP).toEqual({ window: 600, max: 10 });
    expect(ORGANIZATIONS_PER_USER_PER_DAY).toBe(5);
  });

  it("is shared by different users creating different organizations at the same moment", async () => {
    for (let round = 0; round < 3; round++) {
      const address = freshAddress();
      const people = await users(16);

      // Sixteen accounts, sixteen distinct organizations, one address, at once.
      const results = await outcomes(people.map((user) => attempt(user.id, address)));

      expect(results.filter((result) => result === "ok"), `round ${round}: ${results}`).toHaveLength(LIMIT);
      expect(results.filter((result) => result !== "ok")).toEqual(Array(16 - LIMIT).fill("rate_limited"));
      // Every attempt was counted, and exactly the admitted ones created something.
      expect(await counted(address)).toBe(16);
      const owned = await Promise.all(people.map((user) => organizationsOf(user.id)));
      expect(owned.filter((count) => count === 1)).toHaveLength(LIMIT);
      expect(owned.filter((count) => count === 0)).toHaveLength(16 - LIMIT);
    }
  }, 60_000);

  it("a refused attempt creates nothing and uses none of the user's daily allowance", async () => {
    const address = freshAddress();
    const [victim, ...others] = await users(3);
    for (let used = 0; used < LIMIT; used++) await attempt(others[used % 2]!.id, address).catch(() => undefined);
    const slug = freshSlug();

    await expectDomainError(attempt(victim!.id, address, slug), "rate_limited", "rate_limited");

    expect(await db().organization.findUnique({ where: { slug } })).toBeNull();
    expect(await organizationsOf(victim!.id)).toBe(0);
    // The full daily allowance is still there, from addresses that are not exhausted.
    for (let created = 0; created < ORGANIZATIONS_PER_USER_PER_DAY; created++) {
      await expect(attempt(victim!.id, freshAddress())).resolves.toBeDefined();
    }
    // And the address is still exhausted afterwards: successes elsewhere do not reset it.
    await expectDomainError(attempt(victim!.id, address), "rate_limited", "rate_limited");
  });

  it("counts attempts, not successes: refused creations use the address allowance up", async () => {
    const address = freshAddress();
    const [first, second] = await users(2);
    const taken = (await attempt(first!.id, address)).slug;

    for (let refused = 1; refused < LIMIT; refused++) {
      await expectDomainError(attempt(first!.id, address, taken), "conflict", "slug_taken");
    }

    // A different user with a perfectly valid request, from the same address.
    await expectDomainError(attempt(second!.id, address), "rate_limited", "rate_limited");
    expect(await organizationsOf(second!.id)).toBe(0);
    expect(await organizationsOf(first!.id)).toBe(1);
  });

  it("addresses are independent of one another", async () => {
    const [exhausted, other] = [freshAddress(), freshAddress()];
    const people = await users(LIMIT + 1);
    for (const user of people.slice(0, LIMIT)) await attempt(user.id, exhausted);

    await expectDomainError(attempt(people[LIMIT]!.id, exhausted), "rate_limited", "rate_limited");
    await expect(attempt(people[LIMIT]!.id, other)).resolves.toBeDefined();
  });

  it("the window is ten minutes from the first attempt, then a fresh allowance", async () => {
    const address = freshAddress();
    const people = await users(LIMIT + 2);
    const start = new Date();
    for (const user of people.slice(0, LIMIT)) await attempt(user.id, address, freshSlug(), start);

    const nineMinutes = new Date(start.getTime() + 9 * 60_000);
    const elevenMinutes = new Date(start.getTime() + 11 * 60_000);
    await expectDomainError(attempt(people[LIMIT]!.id, address, freshSlug(), nineMinutes), "rate_limited", "rate_limited");
    await expect(attempt(people[LIMIT + 1]!.id, address, freshSlug(), elevenMinutes)).resolves.toBeDefined();
  });

  it("requests with no established address all share one allowance", async () => {
    // A time of its own, so the shared bucket starts a new window here.
    const now = new Date(Date.now() + 60 * 60_000);
    const people = await users(LIMIT + 3);

    const results = await outcomes(people.map((user) => attempt(user.id, null, freshSlug(), now)));

    expect(results.filter((result) => result === "ok")).toHaveLength(LIMIT);
    expect(results.filter((result) => result === "rate_limited")).toHaveLength(3);
  });

  it("the daily limit per user holds across any number of addresses, concurrently", async () => {
    const [user] = await users(1);

    // Twelve requests at once, each from a different address.
    const results = await outcomes(Array.from({ length: 12 }, () => attempt(user!.id, freshAddress())));

    expect(results.filter((result) => result === "ok")).toHaveLength(ORGANIZATIONS_PER_USER_PER_DAY);
    expect(results.filter((result) => result !== "ok")).toEqual(
      Array(12 - ORGANIZATIONS_PER_USER_PER_DAY).fill("rate_limited"),
    );
    expect(await organizationsOf(user!.id)).toBe(ORGANIZATIONS_PER_USER_PER_DAY);
  });

  it("does not wait behind, or rely on, any organization or user lock", async () => {
    const address = freshAddress();
    const [blocked, ...others] = await users(LIMIT + 1);
    const existing = await db().organization.findFirstOrThrow({ where: { deletedAt: null }, select: { id: true } });
    const holder = await pool.connect();
    try {
      // Someone else holds an organization row lock, and the lock that
      // serializes creations by `blocked`. Neither concerns the address limit.
      await holder.query("BEGIN");
      await holder.query("SELECT id FROM organizations WHERE id = $1 FOR UPDATE", [existing.id]);
      await holder.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`organization-create:${blocked!.id}`]);

      // This attempt is counted at once, then waits for its user lock.
      const waiting = attempt(blocked!.id, address);
      await expect.poll(() => counted(address), { timeout: 10_000 }).toBe(1);

      // Nine other users from the same address finish while it waits...
      const results = await outcomes(others.slice(0, LIMIT - 1).map((user) => attempt(user.id, address)));
      expect(results).toEqual(Array(LIMIT - 1).fill("ok"));
      // ...and the next one is refused: the waiting attempt already holds the tenth place.
      await expectDomainError(attempt(others[LIMIT - 1]!.id, address), "rate_limited", "rate_limited");
      expect(await organizationsOf(blocked!.id)).toBe(0);

      await holder.query("COMMIT");
      await expect(waiting).resolves.toBeDefined();
    } finally {
      await holder.query("ROLLBACK").catch(() => undefined);
      holder.release();
    }
    expect(await counted(address)).toBe(LIMIT + 1);
  }, 30_000);

  describe("with the address taken from the trusted resolver", () => {
    const proxy = "10.0.0.1";
    const behindProxy = createClientIpResolver({ header: "x-forwarded-for", trustedProxies: [proxy] });
    const withSecret = createClientIpResolver({
      header: "x-forwarded-for",
      trustedProxies: [],
      proxySecret: "integration-test-proxy-secret",
    });
    const forwarded = (value: string, extra: Record<string, string> = {}) =>
      new Headers({ "x-forwarded-for": value, ...extra });

    it("forged forwarding entries do not buy a new allowance", async () => {
      const client = freshAddress();
      const people = await users(LIMIT + 4);

      // Every request claims a different origin in front of its real address.
      const results = await outcomes(
        people.map((user, index) => {
          const headers = forwarded(`198.51.100.${index + 1}, 203.0.113.${index + 1}, ${client}, ${proxy}`, {
            "x-nexus-client-ip": `192.0.2.${index + 1}`,
            "x-real-ip": `192.0.2.${index + 100}`,
          });
          return attempt(user.id, behindProxy(headers));
        }),
      );

      expect(results.filter((result) => result === "ok")).toHaveLength(LIMIT);
      expect(results.filter((result) => result === "rate_limited")).toHaveLength(4);
      expect(await counted(client)).toBe(LIMIT + 4);
    });

    it("a request that bypasses the proxy is unattributed, whatever address it claims", () => {
      for (const claimed of ["198.51.100.7", "203.0.113.9", "2001:db8::1"]) {
        expect(withSecret(forwarded(claimed))).toBeNull();
        expect(withSecret(forwarded(claimed, { "x-nexus-proxy-secret": "wrong" }))).toBeNull();
        expect(withSecret(forwarded(claimed, { "x-nexus-client-ip": claimed }))).toBeNull();
      }
      expect(withSecret(forwarded("198.51.100.7", { "x-nexus-proxy-secret": "integration-test-proxy-secret" }))).toBe(
        "198.51.100.7",
      );
      // Malformed or all-proxy chains are not guessed at either.
      expect(behindProxy(forwarded(`not-an-address, ${proxy}`))).toBeNull();
      expect(behindProxy(forwarded(proxy))).toBeNull();
    });
  });
});