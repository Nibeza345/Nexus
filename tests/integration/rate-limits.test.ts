import { randomUUID } from "node:crypto";

import { afterAll, describe, expect, it } from "vitest";

import { db } from "@/server/db/client";
import { leaveOrganization, transferOwnership } from "@/server/organizations/members";
import {
  INVITATION_SENDS_PER_USER,
  invitationSendKey,
  ORGANIZATION_CREATION_PER_IP,
  ORGANIZATIONS_PER_USER_PER_DAY,
} from "@/server/organizations/limits";
import { createOrganization, deleteOrganization } from "@/server/organizations/organizations";
import { consumeRateLimit, rateLimitKey } from "@/server/security/rate-limit";

import { addMember, contextFor, createUser, expectDomainError, outcomes } from "./support/tenancy";

/** Milestone 4, Part B: limits on creating organizations, and the limiter itself. */

afterAll(async () => {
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
