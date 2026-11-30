import { createHash, randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { db } from "@/server/db/client";
import type { EmailMessage, Mailer } from "@/server/email/mailer";
import { MemoryMailer } from "@/server/email/mailer";
import { deliverInvitation, invitationEmail } from "@/server/organizations/invitation-email";
import { generateInvitationToken } from "@/server/organizations/invitation-token";
import {
  acceptInvitation,
  declineInvitation,
  invitedEmailFor,
  inviteMember,
  listInvitations,
  previewInvitation,
  resendInvitation,
  revokeInvitation,
} from "@/server/organizations/invitations";
import { changeMemberRole, removeMember, suspendMember, transferOwnership } from "@/server/organizations/members";
import { deleteOrganization } from "@/server/organizations/organizations";
import { ROLES, type Role } from "@/server/rbac/roles";
import { loadTenantContext } from "@/server/tenant/context";

import { createTestPool } from "./support/database";
import {
  activityFor,
  addMember,
  createUser,
  expectDomainError,
  memberState,
  outcomes,
  seedOrganization,
  snapshot,
  type SeededOrganization,
  type TestUser,
} from "./support/tenancy";

/**
 * Milestone 4: invitations, against real PostgreSQL. Happy paths, and every
 * way of misusing them that the brief lists.
 */

afterAll(async () => {
  await db().$disconnect();
});
afterEach(() => vi.restoreAllMocks());

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const later = (ms: number) => new Date(Date.now() + ms);
const freshEmail = (prefix = "invitee") => `${prefix}-${randomUUID().replaceAll("-", "").slice(0, 12)}@example.test`;
const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

/** Invites and returns the raw token, as the email would carry it. */
async function invite(org: SeededOrganization, actor: Role, email: string, role: Role) {
  const { delivery, outcome } = await inviteMember(org.contexts[actor], { email, role });
  const row = await db().invitation.findFirstOrThrow({
    where: { organizationId: org.id, email: email.trim().toLowerCase(), status: "PENDING" },
  });
  return { token: delivery.token, delivery, outcome, id: row.id, row };
}

/** A verified user whose address is `email`. */
async function userWithEmail(email: string, emailVerified = true): Promise<TestUser> {
  return db().user.create({
    data: { name: "Invited Person", email: email.toLowerCase(), emailVerified },
    select: { id: true, email: true, name: true },
  });
}

const invitationRow = (id: string) => db().invitation.findUniqueOrThrow({ where: { id } });
const membershipOf = (organizationId: string, userId: string) =>
  db().organizationMember.findUnique({ where: { organizationId_userId: { organizationId, userId } } });

describe("who may invite, and as what", () => {
  // Rows: actor. Columns: invited role in ROLES order (OWNER, ADMIN, MANAGER, EMPLOYEE).
  const allowed: Record<Role, boolean[]> = {
    OWNER: [false, true, true, true],
    ADMIN: [false, false, true, true],
    MANAGER: [false, false, false, false],
    EMPLOYEE: [false, false, false, false],
  };

  it.each(ROLES)("actor %s: every role", async (actor) => {
    const org = await seedOrganization();
    for (const [index, role] of ROLES.entries()) {
      const [result] = await outcomes([inviteMember(org.contexts[actor], { email: freshEmail(), role })]);
      expect(result, `${actor} invites ${role}`).toBe(allowed[actor][index] ? "ok" : "insufficient_role");
    }
    const created = await db().invitation.count({ where: { organizationId: org.id } });
    expect(created).toBe(allowed[actor].filter(Boolean).length);
  });

  it("nobody can invite an owner, and the database refuses such a row as well", async () => {
    const org = await seedOrganization();

    await expectDomainError(
      inviteMember(org.contexts.OWNER, { email: freshEmail(), role: "OWNER" }),
      "forbidden",
      "insufficient_role",
    );
    await expect(
      db().invitation.create({
        data: {
          organizationId: org.id,
          email: freshEmail(),
          role: "OWNER",
          tokenHash: sha256(randomUUID()),
          expiresAt: later(DAY),
          invitedByMemberId: org.members.owner.memberId,
        },
      }),
    ).rejects.toThrow();
  });

  it("managers and employees cannot list, resend or revoke either", async () => {
    const org = await seedOrganization();
    const { id } = await invite(org, "OWNER", freshEmail(), "EMPLOYEE");
    const before = await snapshot(org.id);

    for (const role of ["MANAGER", "EMPLOYEE"] as const) {
      const results = await outcomes([
        listInvitations(org.contexts[role]),
        resendInvitation(org.contexts[role], id, { now: later(2 * MINUTE) }),
        revokeInvitation(org.contexts[role], id),
      ]);
      expect(results, role).toEqual(["insufficient_role", "insufficient_role", "insufficient_role"]);
    }

    expect(await snapshot(org.id)).toEqual(before);
    expect((await invitationRow(id)).status).toBe("PENDING");
  });

  it("permission is judged on the actor's role in the database now, not in their context", async () => {
    const org = await seedOrganization();
    const staleAdmin = org.contexts.ADMIN;
    const { id } = await invite(org, "ADMIN", freshEmail(), "EMPLOYEE");
    await changeMemberRole(org.contexts.OWNER, org.members.admin.memberId, "EMPLOYEE");

    const results = await outcomes([
      inviteMember(staleAdmin, { email: freshEmail(), role: "EMPLOYEE" }),
      resendInvitation(staleAdmin, id, { now: later(2 * MINUTE) }),
      revokeInvitation(staleAdmin, id),
    ]);

    expect(results).toEqual(["insufficient_role", "insufficient_role", "insufficient_role"]);
  });

  it("a suspended or removed member cannot invite with a context obtained earlier", async () => {
    const org = await seedOrganization();
    const stale = org.contexts.ADMIN;
    await suspendMember(org.contexts.OWNER, org.members.admin.memberId);

    await expectDomainError(
      inviteMember(stale, { email: freshEmail(), role: "EMPLOYEE" }),
      "not_found",
      "organization_not_found",
    );
  });

  it("an admin cannot resend or revoke an invitation to become an admin", async () => {
    const org = await seedOrganization();
    const { id } = await invite(org, "OWNER", freshEmail(), "ADMIN");

    await expectDomainError(resendInvitation(org.contexts.ADMIN, id, { now: later(2 * MINUTE) }), "forbidden", "insufficient_role");
    await expectDomainError(revokeInvitation(org.contexts.ADMIN, id), "forbidden", "insufficient_role");

    expect((await invitationRow(id)).status).toBe("PENDING");
    // ...and the list tells the admin so.
    const [listed] = await listInvitations(org.contexts.ADMIN);
    expect(listed).toMatchObject({ id, manageable: false });
  });
});

describe("creating an invitation", () => {
  it("stores only a hash of the token, for one organization, from a valid inviter, for seven days", async () => {
    const org = await seedOrganization();
    const email = freshEmail();
    const before = Date.now();

    const { token, row } = await invite(org, "ADMIN", email, "MANAGER");

    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(row).toMatchObject({
      organizationId: org.id,
      email,
      role: "MANAGER",
      status: "PENDING",
      tokenHash: sha256(token),
      invitedByMemberId: org.members.admin.memberId,
      sendCount: 1,
      acceptedByUserId: null,
    });
    // The token itself appears nowhere in the row.
    expect(JSON.stringify(row)).not.toContain(token);
    const lifetime = row.expiresAt.getTime() - before;
    expect(lifetime).toBeGreaterThan(7 * DAY - MINUTE);
    expect(lifetime).toBeLessThanOrEqual(7 * DAY + MINUTE);
  });

  it("normalises the address, however it was typed", async () => {
    const org = await seedOrganization();
    const email = freshEmail("Mixed.Case");

    const { row } = await invite(org, "OWNER", `  ${email.toUpperCase()}  `, "EMPLOYEE");

    expect(row.email).toBe(email.toLowerCase());
    // Inviting the same person with different casing is the same invitation.
    await expectDomainError(
      inviteMember(org.contexts.OWNER, { email: email.toLowerCase(), role: "EMPLOYEE" }),
      "conflict",
      "invitation_resend_too_soon",
    );
  });

  it("returns what the email needs, and records the event without the address or token", async () => {
    const org = await seedOrganization();
    const email = freshEmail();

    const { delivery, token, id } = await invite(org, "OWNER", email, "ADMIN");

    expect(delivery).toMatchObject({
      email,
      role: "ADMIN",
      organizationName: org.contexts.OWNER.organization.name,
      inviterName: org.contexts.OWNER.user.name,
    });
    const entry = (await activityFor(org.id)).at(-1);
    expect(entry).toEqual({
      action: "invitation.created",
      actorMemberId: org.members.owner.memberId,
      entityType: "invitation",
      entityId: id,
      metadata: { role: "ADMIN" },
    });
    expect(JSON.stringify(entry)).not.toContain(token);
    expect(JSON.stringify(entry)).not.toContain(email);
  });

  it("refuses an address that already belongs to an active or suspended member", async () => {
    const org = await seedOrganization();
    const before = await db().invitation.count({ where: { organizationId: org.id } });

    for (const member of [org.members.employee, org.members.suspended, org.members.owner]) {
      await expectDomainError(
        inviteMember(org.contexts.OWNER, { email: member.email, role: "EMPLOYEE" }),
        "conflict",
        "already_member",
      );
      // Same answer whatever casing is used.
      await expectDomainError(
        inviteMember(org.contexts.OWNER, { email: member.email.toUpperCase(), role: "EMPLOYEE" }),
        "conflict",
        "already_member",
      );
    }

    expect(await db().invitation.count({ where: { organizationId: org.id } })).toBe(before);
  });

  it("allows inviting back someone who was removed", async () => {
    const org = await seedOrganization();
    const [result] = await outcomes([
      inviteMember(org.contexts.OWNER, { email: org.members.removed.email, role: "EMPLOYEE" }),
    ]);
    expect(result).toBe("ok");
  });

  it("the same address can be invited to two organizations independently", async () => {
    const [a, b] = await Promise.all([seedOrganization(), seedOrganization()]);
    const email = freshEmail();

    const first = await invite(a, "OWNER", email, "EMPLOYEE");
    const second = await invite(b, "OWNER", email, "ADMIN");

    expect(first.row.organizationId).toBe(a.id);
    expect(second.row.organizationId).toBe(b.id);
    expect(first.token).not.toBe(second.token);
  });
});

describe("duplicates, resending and limits", () => {
  it("inviting the same address again with the same role resends, once a minute has passed", async () => {
    const org = await seedOrganization();
    const email = freshEmail();
    const first = await invite(org, "OWNER", email, "EMPLOYEE");

    await expectDomainError(
      inviteMember(org.contexts.OWNER, { email, role: "EMPLOYEE" }, { now: later(59_000) }),
      "conflict",
      "invitation_resend_too_soon",
    );
    const again = await inviteMember(org.contexts.OWNER, { email, role: "EMPLOYEE" }, { now: later(61_000) });

    expect(again.outcome).toBe("resent");
    expect(await db().invitation.count({ where: { organizationId: org.id, email } })).toBe(1);
    const row = await invitationRow(first.id);
    expect(row).toMatchObject({ sendCount: 2, status: "PENDING", tokenHash: sha256(again.delivery.token) });
    expect(row.expiresAt.getTime()).toBeGreaterThan(first.row.expiresAt.getTime());
  });

  it("refuses a second invitation for the same address with a different role", async () => {
    const org = await seedOrganization();
    const email = freshEmail();
    const first = await invite(org, "OWNER", email, "EMPLOYEE");

    await expectDomainError(
      inviteMember(org.contexts.OWNER, { email, role: "ADMIN" }, { now: later(2 * MINUTE) }),
      "conflict",
      "invitation_exists",
    );

    expect(await invitationRow(first.id)).toMatchObject({ role: "EMPLOYEE", sendCount: 1 });
  });

  it("resending rotates the token: the old link dies, the new one works", async () => {
    const org = await seedOrganization();
    const email = freshEmail();
    const first = await invite(org, "ADMIN", email, "EMPLOYEE");
    const user = await userWithEmail(email);

    const { delivery } = await resendInvitation(org.contexts.ADMIN, first.id, { now: later(2 * MINUTE) });

    expect(delivery.token).not.toBe(first.token);
    expect(await previewInvitation(first.token)).toBeNull();
    await expectDomainError(acceptInvitation(first.token, user.id), "not_found", "invitation_invalid");
    expect(await previewInvitation(delivery.token)).toMatchObject({ role: "EMPLOYEE" });
    await expect(acceptInvitation(delivery.token, user.id)).resolves.toMatchObject({ outcome: "joined" });

    expect((await activityFor(org.id)).filter((entry) => entry.action === "invitation.resent")).toEqual([
      {
        action: "invitation.resent",
        actorMemberId: org.members.admin.memberId,
        entityType: "invitation",
        entityId: first.id,
        metadata: { role: "EMPLOYEE", sendCount: 2 },
      },
    ]);
  });

  it("allows five sends in total, at least a minute apart, and no more", async () => {
    const org = await seedOrganization();
    const { id } = await invite(org, "OWNER", freshEmail(), "EMPLOYEE");

    // Four resends are allowed (five sends in all).
    for (let send = 2; send <= 5; send++) {
      await resendInvitation(org.contexts.OWNER, id, { now: later(send * 2 * MINUTE) });
      expect((await invitationRow(id)).sendCount).toBe(send);
    }
    await expectDomainError(
      resendInvitation(org.contexts.OWNER, id, { now: later(60 * MINUTE) }),
      "conflict",
      "invitation_send_limit",
    );

    expect((await invitationRow(id)).sendCount).toBe(5);
  });

  it("an invitation that timed out no longer blocks a new one for that address", async () => {
    const org = await seedOrganization();
    const email = freshEmail();
    const stale = await invite(org, "OWNER", email, "EMPLOYEE");
    const eightDaysOn = later(8 * DAY);

    const fresh = await inviteMember(org.contexts.OWNER, { email, role: "MANAGER" }, { now: eightDaysOn });

    expect(fresh.outcome).toBe("created");
    const rows = await db().invitation.findMany({ where: { organizationId: org.id, email }, orderBy: { createdAt: "asc" } });
    expect(rows.map((row) => [row.status, row.role, row.sendCount])).toEqual([
      ["EXPIRED", "EMPLOYEE", 1],
      ["PENDING", "MANAGER", 1],
    ]);
    // The expiry is recorded as a system event, with no actor.
    expect((await activityFor(org.id)).filter((entry) => entry.action === "invitation.expired")).toEqual([
      { action: "invitation.expired", actorMemberId: null, entityType: "invitation", entityId: stale.id, metadata: {} },
    ]);
    // And the old link is dead even though it was never used.
    expect(await previewInvitation(stale.token, { now: eightDaysOn })).toBeNull();
  });

  it("an expired or closed invitation cannot be resent", async () => {
    const org = await seedOrganization();
    const expired = await invite(org, "OWNER", freshEmail(), "EMPLOYEE");
    const revoked = await invite(org, "OWNER", freshEmail(), "EMPLOYEE");
    await revokeInvitation(org.contexts.OWNER, revoked.id);

    await expectDomainError(resendInvitation(org.contexts.OWNER, expired.id, { now: later(8 * DAY) }), "conflict", "invitation_not_pending");
    await expectDomainError(resendInvitation(org.contexts.OWNER, revoked.id, { now: later(2 * MINUTE) }), "conflict", "invitation_not_pending");
  });

  it("many simultaneous invitations for one address produce exactly one", async () => {
    for (let round = 0; round < 5; round++) {
      const org = await seedOrganization();
      const email = freshEmail();

      // Owner and admin race, eight requests at once, same address and role.
      const results = await outcomes(
        Array.from({ length: 8 }, (_, index) =>
          inviteMember(org.contexts[index % 2 === 0 ? "OWNER" : "ADMIN"], { email, role: "EMPLOYEE" }),
        ),
      );

      expect(results.filter((result) => result === "ok"), `round ${round}: ${results}`).toHaveLength(1);
      // The rest found the first one and were told it had just been sent.
      expect(results.filter((result) => result !== "ok")).toEqual(Array(7).fill("invitation_resend_too_soon"));
      const rows = await db().invitation.findMany({ where: { organizationId: org.id, email } });
      expect(rows.map((row) => [row.status, row.sendCount])).toEqual([["PENDING", 1]]);
    }
  }, 60_000);

  it("simultaneous invitations with different roles: one wins, none is silently overwritten", async () => {
    const org = await seedOrganization();
    const email = freshEmail();

    const results = await outcomes([
      inviteMember(org.contexts.OWNER, { email, role: "ADMIN" }),
      inviteMember(org.contexts.OWNER, { email, role: "MANAGER" }),
      inviteMember(org.contexts.OWNER, { email, role: "EMPLOYEE" }),
    ]);

    expect(results.filter((result) => result === "ok")).toHaveLength(1);
    expect(results.filter((result) => result === "invitation_exists")).toHaveLength(2);
    expect(await db().invitation.count({ where: { organizationId: org.id, email, status: "PENDING" } })).toBe(1);
  });

  it("simultaneous invitations for different addresses all succeed", async () => {
    const org = await seedOrganization();
    const results = await outcomes(
      Array.from({ length: 6 }, () => inviteMember(org.contexts.OWNER, { email: freshEmail(), role: "EMPLOYEE" })),
    );
    expect(results).toEqual(Array(6).fill("ok"));
  });

  it("a uniqueness conflict from the database is reported as a conflict, not an error", async () => {
    const org = await seedOrganization();
    const email = freshEmail();
    await invite(org, "OWNER", email, "EMPLOYEE");

    // What the partial unique index does if the locks were ever bypassed.
    await expect(
      db().invitation.create({
        data: {
          organizationId: org.id,
          email,
          role: "MANAGER",
          tokenHash: sha256(randomUUID()),
          expiresAt: later(DAY),
          invitedByMemberId: org.members.owner.memberId,
        },
      }),
    ).rejects.toMatchObject({ code: "P2002" });
  });
});

describe("listing and revoking", () => {
  it("lists pending invitations without their token hash, marking timed-out ones as expired", async () => {
    const org = await seedOrganization();
    const live = await invite(org, "OWNER", freshEmail("live"), "MANAGER");
    const stale = await invite(org, "ADMIN", freshEmail("stale"), "EMPLOYEE");
    await db().invitation.update({ where: { id: stale.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    const closed = await invite(org, "OWNER", freshEmail("closed"), "EMPLOYEE");
    await revokeInvitation(org.contexts.OWNER, closed.id);

    const listed = await listInvitations(org.contexts.OWNER);

    expect(listed.map((item) => [item.id, item.status]).sort()).toEqual(
      [
        [live.id, "PENDING"],
        [stale.id, "EXPIRED"],
      ].sort(),
    );
    expect(listed.find((item) => item.id === live.id)).toMatchObject({
      email: live.row.email,
      role: "MANAGER",
      sendCount: 1,
      invitedByName: org.contexts.OWNER.user.name,
      manageable: true,
    });
    for (const item of listed) {
      expect(Object.keys(item)).not.toContain("tokenHash");
      expect(JSON.stringify(item)).not.toContain(live.row.tokenHash);
    }
  });

  it("revoking kills the link at once and is recorded", async () => {
    const org = await seedOrganization();
    const email = freshEmail();
    const { token, id } = await invite(org, "ADMIN", email, "EMPLOYEE");
    const user = await userWithEmail(email);

    await revokeInvitation(org.contexts.ADMIN, id);

    expect(await invitationRow(id)).toMatchObject({ status: "REVOKED" });
    expect(await previewInvitation(token)).toBeNull();
    await expectDomainError(acceptInvitation(token, user.id), "not_found", "invitation_invalid");
    expect(await membershipOf(org.id, user.id)).toBeNull();
    expect((await activityFor(org.id)).at(-1)).toEqual({
      action: "invitation.revoked",
      actorMemberId: org.members.admin.memberId,
      entityType: "invitation",
      entityId: id,
      metadata: { reason: "revoked_by_member" },
    });
    await expectDomainError(revokeInvitation(org.contexts.ADMIN, id), "conflict", "invitation_not_pending");
  });

  it("after a revocation the address can be invited again", async () => {
    const org = await seedOrganization();
    const email = freshEmail();
    const first = await invite(org, "OWNER", email, "EMPLOYEE");
    await revokeInvitation(org.contexts.OWNER, first.id);

    const second = await inviteMember(org.contexts.OWNER, { email, role: "ADMIN" });

    expect(second.outcome).toBe("created");
  });
});

describe("cross-organization access", () => {
  it("no role in another organization can see, resend or revoke an invitation", async () => {
    const [victim, attacker] = await Promise.all([seedOrganization(), seedOrganization()]);
    const { id, token } = await invite(victim, "OWNER", freshEmail(), "EMPLOYEE");
    const before = await invitationRow(id);

    for (const role of ROLES) {
      const context = attacker.contexts[role];
      const results = await outcomes([
        resendInvitation(context, id, { now: later(2 * MINUTE) }),
        revokeInvitation(context, id),
      ]);
      // Owners and admins are told it does not exist; lower roles are
      // stopped before the id is looked up.
      const expected = ["OWNER", "ADMIN"].includes(role) ? "invitation_not_found" : "insufficient_role";
      expect(results, role).toEqual([expected, expected]);
      if (["OWNER", "ADMIN"].includes(role)) {
        expect((await listInvitations(context)).map((item) => item.id)).not.toContain(id);
      }
    }

    expect(await invitationRow(id)).toEqual(before);
    expect(await previewInvitation(token)).not.toBeNull();
  });

  it("an invitation only ever admits someone to the organization that issued it", async () => {
    const [a, b] = await Promise.all([seedOrganization(), seedOrganization()]);
    const email = freshEmail();
    const { token } = await invite(a, "OWNER", email, "MANAGER");
    const user = await userWithEmail(email);

    const result = await acceptInvitation(token, user.id);

    expect(result.organizationSlug).toBe(a.slug);
    expect(await membershipOf(a.id, user.id)).toMatchObject({ role: "MANAGER", status: "ACTIVE" });
    expect(await membershipOf(b.id, user.id)).toBeNull();
    expect(await loadTenantContext(user.id, b.slug)).toBeNull();
  });

  it("the database refuses an invitation whose inviter belongs to another organization", async () => {
    const [a, b] = await Promise.all([seedOrganization(), seedOrganization()]);

    await expect(
      db().invitation.create({
        data: {
          organizationId: a.id,
          email: freshEmail(),
          role: "EMPLOYEE",
          tokenHash: sha256(randomUUID()),
          expiresAt: later(DAY),
          invitedByMemberId: b.members.owner.memberId,
        },
      }),
    ).rejects.toMatchObject({ code: "P2003" });
  });
});

describe("accepting an invitation", () => {
  it("a verified user with the invited address joins with the invited role", async () => {
    const org = await seedOrganization();
    const email = freshEmail();
    const { token, id } = await invite(org, "ADMIN", email, "MANAGER");
    const user = await userWithEmail(email);

    const result = await acceptInvitation(token, user.id);

    expect(result).toEqual({ organizationSlug: org.slug, outcome: "joined" });
    const membership = await membershipOf(org.id, user.id);
    expect(membership).toMatchObject({ role: "MANAGER", status: "ACTIVE" });
    expect(await invitationRow(id)).toMatchObject({ status: "ACCEPTED", acceptedByUserId: user.id });
    expect((await loadTenantContext(user.id, org.slug))?.role).toBe("MANAGER");
    expect((await activityFor(org.id)).at(-1)).toEqual({
      action: "invitation.accepted",
      actorMemberId: membership!.id,
      entityType: "invitation",
      entityId: id,
      metadata: { role: "MANAGER", outcome: "joined" },
    });
  });

  it("a token works once", async () => {
    const org = await seedOrganization();
    const email = freshEmail();
    const { token } = await invite(org, "OWNER", email, "EMPLOYEE");
    const user = await userWithEmail(email);
    await acceptInvitation(token, user.id);

    await expectDomainError(acceptInvitation(token, user.id), "not_found", "invitation_invalid");
    await expectDomainError(declineInvitation(token), "not_found", "invitation_invalid");
    expect(await previewInvitation(token)).toBeNull();
    expect(await db().organizationMember.count({ where: { organizationId: org.id, userId: user.id } })).toBe(1);
  });

  it("is refused for a signed-in user whose address is not the invited one", async () => {
    const org = await seedOrganization();
    const { token, id } = await invite(org, "OWNER", freshEmail(), "ADMIN");
    const other = await createUser("Somebody Else");

    await expectDomainError(acceptInvitation(token, other.id), "forbidden", "invitation_email_mismatch");

    expect(await membershipOf(org.id, other.id)).toBeNull();
    // The invitation is untouched and still usable by its real recipient.
    expect(await invitationRow(id)).toMatchObject({ status: "PENDING", acceptedByUserId: null });
    expect(await previewInvitation(token)).not.toBeNull();
  });

  it("is refused for an account whose email is not verified", async () => {
    const org = await seedOrganization();
    const email = freshEmail();
    const { token, id } = await invite(org, "OWNER", email, "EMPLOYEE");
    const unverified = await userWithEmail(email, false);

    await expectDomainError(acceptInvitation(token, unverified.id), "forbidden", "email_not_verified");

    expect(await membershipOf(org.id, unverified.id)).toBeNull();
    expect((await invitationRow(id)).status).toBe("PENDING");
  });

  it("gives one answer for unknown, malformed, expired, revoked, declined and used tokens", async () => {
    const org = await seedOrganization();
    const user = await createUser();
    const make = async () => {
      const email = freshEmail();
      const created = await invite(org, "OWNER", email, "EMPLOYEE");
      return { ...created, user: await userWithEmail(email) };
    };
    const [expired, revoked, declined, used] = await Promise.all([make(), make(), make(), make()]);
    await revokeInvitation(org.contexts.OWNER, revoked.id);
    await declineInvitation(declined.token);
    await acceptInvitation(used.token, used.user.id);

    const attempts: [string, () => Promise<unknown>][] = [
      ["unknown", () => acceptInvitation(generateInvitationToken().token, user.id)],
      ["malformed", () => acceptInvitation("not-a-token", user.id)],
      ["empty", () => acceptInvitation("", user.id)],
      ["not a string", () => acceptInvitation({ token: "x" }, user.id)],
      ["the hash itself", () => acceptInvitation(expired.row.tokenHash, expired.user.id)],
      ["expired", () => acceptInvitation(expired.token, expired.user.id, { now: later(8 * DAY) })],
      ["revoked", () => acceptInvitation(revoked.token, revoked.user.id)],
      ["declined", () => acceptInvitation(declined.token, declined.user.id)],
      ["used", () => acceptInvitation(used.token, used.user.id)],
    ];
    for (const [label, attempt] of attempts) {
      await expectDomainError(attempt(), "not_found", "invitation_invalid").catch((error) => {
        throw new Error(`${label}: ${(error as Error).message}`);
      });
    }

    for (const refused of [expired, revoked, declined]) {
      expect(await membershipOf(org.id, refused.user.id)).toBeNull();
    }
  });

  it("an attempt on a timed-out invitation closes it as expired", async () => {
    const org = await seedOrganization();
    const email = freshEmail();
    const { token, id } = await invite(org, "OWNER", email, "EMPLOYEE");
    const user = await userWithEmail(email);

    await expectDomainError(acceptInvitation(token, user.id, { now: later(8 * DAY) }), "not_found", "invitation_invalid");

    expect((await invitationRow(id)).status).toBe("EXPIRED");
    expect((await activityFor(org.id)).at(-1)).toMatchObject({ action: "invitation.expired", entityId: id, actorMemberId: null });
  });

  it("exactly at the expiry instant the invitation is no longer valid", async () => {
    const org = await seedOrganization();
    const email = freshEmail();
    const { token, row } = await invite(org, "OWNER", email, "EMPLOYEE");
    const user = await userWithEmail(email);

    await expectDomainError(acceptInvitation(token, user.id, { now: row.expiresAt }), "not_found", "invitation_invalid");
  });

  it("ten simultaneous acceptances of one token produce exactly one membership", async () => {
    for (let round = 0; round < 5; round++) {
      const org = await seedOrganization();
      const email = freshEmail();
      const { token, id } = await invite(org, "OWNER", email, "EMPLOYEE");
      const user = await userWithEmail(email);

      const results = await outcomes(Array.from({ length: 10 }, () => acceptInvitation(token, user.id)));

      expect(results.filter((result) => result === "ok"), `round ${round}: ${results}`).toHaveLength(1);
      expect(results.filter((result) => result !== "ok")).toEqual(Array(9).fill("invitation_invalid"));
      expect(await db().organizationMember.count({ where: { organizationId: org.id, userId: user.id } })).toBe(1);
      expect(
        (await activityFor(org.id)).filter((entry) => entry.action === "invitation.accepted" && entry.entityId === id),
      ).toHaveLength(1);
    }
  }, 60_000);

  it("acceptance racing with revocation: one of them happens, never both", async () => {
    for (let round = 0; round < 8; round++) {
      const org = await seedOrganization();
      const email = freshEmail();
      const { token, id } = await invite(org, "OWNER", email, "EMPLOYEE");
      const user = await userWithEmail(email);

      const [accept, revoke] = await outcomes([
        acceptInvitation(token, user.id),
        revokeInvitation(org.contexts.OWNER, id),
      ]);

      const row = await invitationRow(id);
      const membership = await membershipOf(org.id, user.id);
      expect([accept === "ok", revoke === "ok"].filter(Boolean), `round ${round}: ${accept}/${revoke}`).toHaveLength(1);
      // The membership exists exactly when the invitation says accepted.
      expect(membership !== null).toBe(row.status === "ACCEPTED");
      expect(row.status).toBe(accept === "ok" ? "ACCEPTED" : "REVOKED");
    }
  }, 60_000);

  it("acceptance racing with a resend: the old token wins or is dead, never half of each", async () => {
    for (let round = 0; round < 8; round++) {
      const org = await seedOrganization();
      const email = freshEmail();
      const { token, id } = await invite(org, "OWNER", email, "EMPLOYEE");
      const user = await userWithEmail(email);

      const [accept, resend] = await outcomes([
        acceptInvitation(token, user.id),
        resendInvitation(org.contexts.OWNER, id, { now: later(2 * MINUTE) }),
      ]);

      const row = await invitationRow(id);
      const membership = await membershipOf(org.id, user.id);
      if (accept === "ok") {
        expect(row.status).toBe("ACCEPTED");
        expect(resend, `round ${round}`).toBe("invitation_not_pending");
        expect(membership).not.toBeNull();
      } else {
        // Resent first: the presented token is no longer the current one.
        expect(resend, `round ${round}`).toBe("ok");
        expect(row).toMatchObject({ status: "PENDING", sendCount: 2 });
        expect(membership).toBeNull();
      }
    }
  }, 60_000);

  it("two different accounts cannot both use one invitation", async () => {
    const org = await seedOrganization();
    const email = freshEmail();
    const { token } = await invite(org, "OWNER", email, "EMPLOYEE");
    const recipient = await userWithEmail(email);
    const others = await Promise.all([createUser(), createUser(), createUser()]);

    const results = await outcomes([
      ...others.map((other) => acceptInvitation(token, other.id)),
      acceptInvitation(token, recipient.id),
    ]);

    expect(results.slice(0, 3).every((result) => result !== "ok")).toBe(true);
    expect(results[3]).toBe("ok");
    for (const other of others) expect(await membershipOf(org.id, other.id)).toBeNull();
  });
});

describe("the inviter's authority is re-checked at acceptance", () => {
  const scenario = async (role: Role) => {
    const org = await seedOrganization();
    const email = freshEmail();
    const created = await invite(org, "ADMIN", email, role);
    return { org, ...created, user: await userWithEmail(email) };
  };

  it.each([
    ["demoted to a role that cannot invite", (org: SeededOrganization) => changeMemberRole(org.contexts.OWNER, org.members.admin.memberId, "EMPLOYEE")],
    ["suspended", (org: SeededOrganization) => suspendMember(org.contexts.OWNER, org.members.admin.memberId)],
    ["removed", (org: SeededOrganization) => removeMember(org.contexts.OWNER, org.members.admin.memberId)],
  ])("an invitation from an admin who was since %s grants nothing", async (_label, change) => {
    const { org, token, id, user } = await scenario("MANAGER");
    await change(org);

    await expectDomainError(acceptInvitation(token, user.id), "not_found", "invitation_invalid");

    expect(await membershipOf(org.id, user.id)).toBeNull();
    expect((await invitationRow(id)).status).toBe("REVOKED");
    expect((await activityFor(org.id)).at(-1)).toEqual({
      action: "invitation.revoked",
      actorMemberId: null,
      entityType: "invitation",
      entityId: id,
      metadata: { reason: "inviter_not_authorized" },
    });
  });

  it("an owner who steps down to admin can no longer bring in an admin, but still an employee", async () => {
    const org = await seedOrganization();
    const [adminEmail, employeeEmail] = [freshEmail("admin"), freshEmail("employee")];
    const adminInvite = await invite(org, "OWNER", adminEmail, "ADMIN");
    const employeeInvite = await invite(org, "OWNER", employeeEmail, "EMPLOYEE");
    const [futureAdmin, futureEmployee] = await Promise.all([userWithEmail(adminEmail), userWithEmail(employeeEmail)]);
    await transferOwnership(org.contexts.OWNER, org.members.manager.memberId);

    await expectDomainError(acceptInvitation(adminInvite.token, futureAdmin.id), "not_found", "invitation_invalid");
    await expect(acceptInvitation(employeeInvite.token, futureEmployee.id)).resolves.toMatchObject({ outcome: "joined" });

    expect(await membershipOf(org.id, futureAdmin.id)).toBeNull();
    expect(await membershipOf(org.id, futureEmployee.id)).toMatchObject({ role: "EMPLOYEE" });
  });

  it("a role edited on the invitation after it was issued is not honoured beyond the inviter's reach", async () => {
    const { org, token, id, user } = await scenario("EMPLOYEE");

    // Someone with database access raises the role. OWNER is impossible
    // (CHECK constraint); ADMIN is beyond what the inviting admin may grant.
    await expect(db().invitation.update({ where: { id }, data: { role: "OWNER" } })).rejects.toThrow();
    await db().invitation.update({ where: { id }, data: { role: "ADMIN" } });

    await expectDomainError(acceptInvitation(token, user.id), "not_found", "invitation_invalid");
    expect(await membershipOf(org.id, user.id)).toBeNull();
  });

  it("the role granted is the one on the invitation, whatever role the inviter holds", async () => {
    const { org, token, user } = await scenario("EMPLOYEE");

    await acceptInvitation(token, user.id);

    expect(await membershipOf(org.id, user.id)).toMatchObject({ role: "EMPLOYEE" });
  });
});

describe("people who are, or were, already members", () => {
  it("an active member who accepts keeps their role exactly as it was: no escalation", async () => {
    const org = await seedOrganization();
    const email = freshEmail();
    const { token, id } = await invite(org, "OWNER", email, "ADMIN");
    // They join another way first, as an employee.
    const user = await userWithEmail(email);
    const member = await addMember(org.id, "EMPLOYEE", "ACTIVE", user);

    const result = await acceptInvitation(token, user.id);

    expect(result.outcome).toBe("already_member");
    expect(await memberState(member.memberId)).toEqual({ role: "EMPLOYEE", status: "ACTIVE" });
    expect((await invitationRow(id)).status).toBe("ACCEPTED");
    expect((await activityFor(org.id)).at(-1)?.metadata).toEqual({ role: "EMPLOYEE", outcome: "already_member" });
  });

  it("an active member is not demoted by accepting either", async () => {
    const org = await seedOrganization();
    const email = freshEmail();
    const { token } = await invite(org, "OWNER", email, "EMPLOYEE");
    const user = await userWithEmail(email);
    const member = await addMember(org.id, "ADMIN", "ACTIVE", user);

    await acceptInvitation(token, user.id);

    expect(await memberState(member.memberId)).toEqual({ role: "ADMIN", status: "ACTIVE" });
  });

  it("a removed member is reactivated with the invitation's role, not their former one", async () => {
    const org = await seedOrganization();
    const former = await addMember(org.id, "ADMIN", "REMOVED");
    const { token } = await invite(org, "OWNER", former.email, "EMPLOYEE");

    const result = await acceptInvitation(token, former.id);

    expect(result.outcome).toBe("reactivated");
    const row = await db().organizationMember.findUniqueOrThrow({ where: { id: former.memberId } });
    expect(row).toMatchObject({ role: "EMPLOYEE", status: "ACTIVE", removedAt: null });
    expect(await db().organizationMember.count({ where: { organizationId: org.id, userId: former.id } })).toBe(1);
    expect((await loadTenantContext(former.id, org.slug))?.role).toBe("EMPLOYEE");
  });

  it("a removed owner invited back as an employee comes back as an employee", async () => {
    const org = await seedOrganization();
    const formerOwner = await addMember(org.id, "OWNER", "REMOVED");
    const { token } = await invite(org, "OWNER", formerOwner.email, "EMPLOYEE");

    await acceptInvitation(token, formerOwner.id);

    expect(await memberState(formerOwner.memberId)).toEqual({ role: "EMPLOYEE", status: "ACTIVE" });
  });

  it("a member suspended after being invited cannot use the invitation to get back in", async () => {
    const org = await seedOrganization();
    const email = freshEmail();
    const { token, id } = await invite(org, "OWNER", email, "ADMIN");
    const user = await userWithEmail(email);
    const member = await addMember(org.id, "EMPLOYEE", "SUSPENDED", user);

    await expectDomainError(acceptInvitation(token, user.id), "not_found", "invitation_invalid");

    expect(await memberState(member.memberId)).toEqual({ role: "EMPLOYEE", status: "SUSPENDED" });
    expect((await invitationRow(id)).status).toBe("REVOKED");
    expect((await activityFor(org.id)).at(-1)?.metadata).toEqual({ reason: "member_suspended" });
    expect(await loadTenantContext(user.id, org.slug)).toBeNull();
  });
});

describe("declining", () => {
  it("closes the invitation; it cannot then be accepted", async () => {
    const org = await seedOrganization();
    const email = freshEmail();
    const { token, id } = await invite(org, "OWNER", email, "EMPLOYEE");
    const user = await userWithEmail(email);

    await declineInvitation(token);

    expect((await invitationRow(id)).status).toBe("DECLINED");
    await expectDomainError(acceptInvitation(token, user.id), "not_found", "invitation_invalid");
    await expectDomainError(declineInvitation(token), "not_found", "invitation_invalid");
    expect((await activityFor(org.id)).at(-1)).toMatchObject({ action: "invitation.declined", actorMemberId: null, entityId: id });
  });

  it("a guessed or malformed token declines nothing", async () => {
    const org = await seedOrganization();
    const { id } = await invite(org, "OWNER", freshEmail(), "EMPLOYEE");

    await expectDomainError(declineInvitation(generateInvitationToken().token), "not_found", "invitation_invalid");
    await expectDomainError(declineInvitation("x"), "not_found", "invitation_invalid");

    expect((await invitationRow(id)).status).toBe("PENDING");
  });
});

describe("deleting an organization with invitations pending", () => {
  it("revokes them, and their links stop working", async () => {
    const org = await seedOrganization();
    const email = freshEmail();
    const first = await invite(org, "OWNER", email, "EMPLOYEE");
    const second = await invite(org, "ADMIN", freshEmail(), "MANAGER");
    const user = await userWithEmail(email);

    await deleteOrganization(org.contexts.OWNER, org.slug);

    expect((await invitationRow(first.id)).status).toBe("REVOKED");
    expect((await invitationRow(second.id)).status).toBe("REVOKED");
    expect(await previewInvitation(first.token)).toBeNull();
    await expectDomainError(acceptInvitation(first.token, user.id), "not_found", "invitation_invalid");
    expect(await membershipOf(org.id, user.id)).toBeNull();
    expect((await activityFor(org.id)).at(-1)).toMatchObject({
      action: "organization.deleted",
      metadata: { pendingInvitationsRevoked: 2 },
    });
  });

  it("even an invitation still marked pending cannot admit anyone to a deleted organization", async () => {
    const org = await seedOrganization();
    const email = freshEmail();
    const { token, id } = await invite(org, "OWNER", email, "EMPLOYEE");
    const user = await userWithEmail(email);
    // Deleted by direct SQL, bypassing the service that revokes invitations.
    await db().organization.update({ where: { id: org.id }, data: { deletedAt: new Date() } });
    expect((await invitationRow(id)).status).toBe("PENDING");

    expect(await previewInvitation(token)).toBeNull();
    expect(await invitedEmailFor(token)).toBeNull();
    await expectDomainError(acceptInvitation(token, user.id), "not_found", "invitation_invalid");
    expect(await membershipOf(org.id, user.id)).toBeNull();
  });
});

describe("opening an invitation link changes nothing", () => {
  it("previewing any number of times leaves the invitation and the audit trail untouched", async () => {
    const org = await seedOrganization();
    const email = freshEmail();
    const { token, id } = await invite(org, "OWNER", email, "MANAGER");
    const before = { row: await invitationRow(id), state: await snapshot(org.id) };

    const previews = await Promise.all(Array.from({ length: 20 }, () => previewInvitation(token)));
    await Promise.all(Array.from({ length: 20 }, () => invitedEmailFor(token)));

    expect(previews.every((preview) => preview?.role === "MANAGER")).toBe(true);
    expect(await invitationRow(id)).toEqual(before.row);
    expect(await snapshot(org.id)).toEqual(before.state);
  });

  it("shows the organization, role and inviter, and only a masked address", async () => {
    const org = await seedOrganization();
    const email = freshEmail("recipient");
    const { token } = await invite(org, "ADMIN", email, "EMPLOYEE");

    const preview = await previewInvitation(token);

    expect(preview).toMatchObject({
      organizationName: org.contexts.ADMIN.organization.name,
      role: "EMPLOYEE",
      inviterName: org.contexts.ADMIN.user.name,
      emailHint: `r••••@example.test`,
    });
    expect(JSON.stringify(preview)).not.toContain(email);
    expect(Object.keys(preview!).sort()).toEqual(["emailHint", "expiresAt", "inviterName", "organizationName", "role"]);
  });
});

describe("the invitation email", () => {
  const delivery = {
    email: "recipient@example.test",
    token: generateInvitationToken().token,
    role: "ADMIN" as const,
    organizationName: "Acme <Trading> & Co",
    inviterName: 'Amina "Boss" Keza',
    expiresAt: new Date("2026-12-07T09:30:00.000Z"),
  };

  it("names the organization, inviter, role and expiry, and links to the invitation page", () => {
    const message = invitationEmail(delivery, "https://nexus.example.com");

    expect(message.to).toBe(delivery.email);
    expect(message.subject).toContain("Acme <Trading> & Co");
    expect(message.text).toContain('Amina "Boss" Keza has invited you to join Acme <Trading> & Co on NEXUS as an admin.');
    expect(message.text).toContain("7 December 2026");
    const link = new URL(/https?:\/\/\S+/.exec(message.text)![0]);
    expect(link.origin).toBe("https://nexus.example.com");
    expect(link.pathname).toBe("/invite");
    expect(link.searchParams.get("token")).toBe(delivery.token);
    // Never a link straight to an API endpoint.
    expect(message.text).not.toContain("/api/");
    expect(message.html).not.toContain("/api/");
  });

  it("escapes names in the HTML part", () => {
    const message = invitationEmail(delivery, "https://nexus.example.com");
    expect(message.html).toContain("Acme &lt;Trading&gt; &amp; Co");
    expect(message.html).not.toContain("<Trading>");
    expect(message.html).toContain("Amina &quot;Boss&quot; Keza");
  });

  it("is sent with the real token, which matches the stored hash", async () => {
    const org = await seedOrganization();
    const mailer = new MemoryMailer();
    const { delivery: real, row } = await invite(org, "OWNER", freshEmail(), "EMPLOYEE");

    const sent = await deliverInvitation(real, { mailer, appUrl: "http://localhost:3000" });

    expect(sent).toBe(true);
    const link = new URL(/https?:\/\/\S+/.exec(mailer.sent[0]!.text)![0]);
    expect(sha256(link.searchParams.get("token")!)).toBe(row.tokenHash);
  });

  it("a delivery failure leaves a consistent invitation that can be sent again", async () => {
    const org = await seedOrganization();
    const email = freshEmail();
    const failing: Mailer = {
      async send(_message: EmailMessage) {
        throw new Error("SMTP connection refused");
      },
    };
    const first = await invite(org, "OWNER", email, "EMPLOYEE");

    const sent = await deliverInvitation(first.delivery, { mailer: failing, appUrl: "http://localhost:3000" });

    expect(sent).toBe(false);
    // Still exactly one pending invitation; nothing half-done.
    expect(await invitationRow(first.id)).toMatchObject({ status: "PENDING", sendCount: 1 });
    const working = new MemoryMailer();
    const { delivery } = await resendInvitation(org.contexts.OWNER, first.id, { now: later(2 * MINUTE) });
    expect(await deliverInvitation(delivery, { mailer: working, appUrl: "http://localhost:3000" })).toBe(true);
    const user = await userWithEmail(email);
    await expect(acceptInvitation(delivery.token, user.id)).resolves.toMatchObject({ outcome: "joined" });
  });
});

describe("no secrets in records, errors or logs", () => {
  it("across a full lifecycle, no token or token hash reaches the audit trail, errors or console", async () => {
    const logged: string[] = [];
    for (const method of ["log", "info", "warn", "error", "debug"] as const) {
      vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
        logged.push(args.map((arg) => (typeof arg === "string" ? arg : JSON.stringify(arg))).join(" "));
      });
    }
    const org = await seedOrganization();
    const email = freshEmail();
    const secrets: string[] = [];
    const errors: string[] = [];
    const attempt = async (operation: Promise<unknown>) => {
      try {
        await operation;
      } catch (error) {
        errors.push(`${(error as Error).name}: ${(error as Error).message}`);
      }
    };

    const first = await invite(org, "OWNER", email, "EMPLOYEE");
    secrets.push(first.token, first.row.tokenHash);
    const resent = await resendInvitation(org.contexts.OWNER, first.id, { now: later(2 * MINUTE) });
    secrets.push(resent.delivery.token, sha256(resent.delivery.token));
    const stranger = await createUser();
    await attempt(acceptInvitation(first.token, stranger.id)); // dead token
    await attempt(acceptInvitation(resent.delivery.token, stranger.id)); // wrong account
    await attempt(resendInvitation(org.contexts.OWNER, first.id, { now: later(2 * MINUTE + 5000) })); // too soon
    await attempt(inviteMember(org.contexts.EMPLOYEE, { email: freshEmail(), role: "EMPLOYEE" })); // forbidden
    const user = await userWithEmail(email);
    await acceptInvitation(resent.delivery.token, user.id);
    await attempt(acceptInvitation(resent.delivery.token, user.id)); // reused

    const trail = JSON.stringify(await activityFor(org.id));
    const everything = [trail, ...errors, ...logged].join("\n");
    for (const secret of secrets) expect(everything).not.toContain(secret);
    // The invited address is not copied into the trail either.
    expect(trail).not.toContain(email);
    // Errors are reasons from the closed list, nothing more.
    for (const error of errors) expect(error).toMatch(/^DomainError: (not_found|forbidden|conflict): [a-z_]+$/);
    expect(errors).toHaveLength(5);
  });
});

/**
 * A decline racing a resend, a revoke or a new invitation for the address.
 *
 * Declining is done by someone who is not a member, with nothing but the
 * token, so it is the operation most easily left outside the locking that
 * protects the others. These tests build the interleaving deterministically:
 * an outside transaction holds the invitation row, so the decline stops at
 * its UPDATE with its locks held; the manager's operation then starts; then
 * the row is released.
 *
 * What must happen: the manager's operation waits, then sees the invitation
 * declined and acts on that.
 *
 * What these tests caught, and now guard against:
 * - Declining used to take the address lock before touching the
 *   organization row, the reverse of every other operation. This exact
 *   interleaving then ended in a PostgreSQL deadlock (40P01).
 * - With no locks at all on the decline, the manager would re-read the
 *   invitation while it still said PENDING, queue an unconditional UPDATE
 *   behind the decline, and overwrite it: both would report success.
 */
describe("declining against a simultaneous resend or revoke", () => {
  let pool: pg.Pool;
  beforeAll(() => {
    pool = createTestPool();
  });
  afterAll(async () => {
    await pool.end();
  });

  const waitingBackends = async () =>
    (
      await pool.query<{ waiting: number }>(
        `SELECT count(*)::int AS waiting FROM pg_stat_activity
          WHERE datname = current_database() AND wait_event_type = 'Lock'`,
      )
    ).rows[0]!.waiting;

  async function declineThen(manage: (org: SeededOrganization, id: string, email: string) => Promise<unknown>) {
    const org = await seedOrganization();
    const created = await invite(org, "OWNER", freshEmail(), "EMPLOYEE");
    const holder = await pool.connect();
    try {
      await holder.query("BEGIN");
      await holder.query("SELECT id FROM invitations WHERE id = $1 FOR UPDATE", [created.id]);

      // 1. The decline: takes the per-address lock, then waits for the row.
      const declined = outcomes([declineInvitation(created.token)]);
      await expect.poll(waitingBackends, { timeout: 10_000 }).toBe(1);
      // 2. The manager's operation, while the decline is in flight.
      const managed = outcomes([manage(org, created.id, created.row.email)]);
      await expect.poll(waitingBackends, { timeout: 10_000 }).toBe(2);

      await holder.query("COMMIT");
      return { org, created, declined: (await declined)[0], managed: (await managed)[0] };
    } finally {
      await holder.query("ROLLBACK").catch(() => undefined);
      holder.release();
    }
  }

  /**
   * The same construction with an acceptance in flight: it has taken the
   * organization lock and the address lock, and waits for the invitation row.
   */
  async function acceptThen(second: (org: SeededOrganization, created: Awaited<ReturnType<typeof invite>>) => Promise<unknown>) {
    const org = await seedOrganization();
    const email = freshEmail();
    const created = await invite(org, "OWNER", email, "EMPLOYEE");
    const user = await userWithEmail(email);
    const holder = await pool.connect();
    try {
      await holder.query("BEGIN");
      await holder.query("SELECT id FROM invitations WHERE id = $1 FOR UPDATE", [created.id]);
      const accepted = outcomes([acceptInvitation(created.token, user.id)]);
      await expect.poll(waitingBackends, { timeout: 10_000 }).toBe(1);
      const other = outcomes([second(org, created)]);
      await expect.poll(waitingBackends, { timeout: 10_000 }).toBe(2);
      await holder.query("COMMIT");
      return { org, created, user, accepted: (await accepted)[0], other: (await other)[0] };
    } finally {
      await holder.query("ROLLBACK").catch(() => undefined);
      holder.release();
    }
  }

  it.each([
    ["a decline", (_org: SeededOrganization, created: { token: string }) => declineInvitation(created.token), "invitation_invalid"],
    ["a revoke", (org: SeededOrganization, created: { id: string }) => revokeInvitation(org.contexts.OWNER, created.id), "invitation_not_pending"],
    [
      "a resend",
      (org: SeededOrganization, created: { id: string }) => resendInvitation(org.contexts.OWNER, created.id, { now: later(2 * MINUTE) }),
      "invitation_not_pending",
    ],
    [
      "a second acceptance",
      (_org: SeededOrganization, created: { token: string; row: { email: string } }) =>
        db()
          .user.findUniqueOrThrow({ where: { email: created.row.email } })
          .then((user) => acceptInvitation(created.token, user.id)),
      "invitation_invalid",
    ],
  ] as const)("%s that arrives during an acceptance waits, then finds the invitation used; nothing deadlocks", async (_label, second, expected) => {
    const { org, created, user, accepted, other } = await acceptThen(second as never);

    expect([accepted, other]).toEqual(["ok", expected]);
    expect((await invitationRow(created.id)).status).toBe("ACCEPTED");
    expect(await db().organizationMember.count({ where: { organizationId: org.id, userId: user.id } })).toBe(1);
  });

  it("expiry settled by a new invitation during a decline does not deadlock, and the decline stands", async () => {
    // The decline is in flight when the same address is invited again, at a
    // time by which the first invitation would have expired.
    const { org, created, declined, managed } = await declineThen((seeded, _id, email) =>
      inviteMember(seeded.contexts.OWNER, { email, role: "MANAGER" }, { now: later(8 * DAY) }),
    );

    expect([declined, managed]).toEqual(["ok", "ok"]);
    const rows = await db().invitation.findMany({
      where: { organizationId: org.id, email: created.row.email },
      orderBy: { createdAt: "asc" },
    });
    // Declined, not overwritten as expired; and a fresh invitation beside it.
    expect(rows.map((row) => [row.status, row.role])).toEqual([
      ["DECLINED", "EMPLOYEE"],
      ["PENDING", "MANAGER"],
    ]);
    expect((await activityFor(org.id)).filter((entry) => entry.action === "invitation.expired")).toEqual([]);
  });
  it("a revoke that arrives during a decline is refused; the invitation is declined once", async () => {
    const { org, created, declined, managed } = await declineThen((seeded, id) =>
      revokeInvitation(seeded.contexts.OWNER, id),
    );

    expect([declined, managed]).toEqual(["ok", "invitation_not_pending"]);
    expect((await invitationRow(created.id)).status).toBe("DECLINED");
    const closing = (await activityFor(org.id)).filter((entry) => entry.entityId === created.id).map((entry) => entry.action);
    expect(closing).toEqual(["invitation.created", "invitation.declined"]);
  });

  it("a resend that arrives during a decline is refused; no new link is issued for a declined invitation", async () => {
    const { org, created, declined, managed } = await declineThen((seeded, id) =>
      resendInvitation(seeded.contexts.OWNER, id, { now: later(2 * MINUTE) }),
    );

    expect([declined, managed]).toEqual(["ok", "invitation_not_pending"]);
    // Token, expiry and send count are exactly as first issued.
    expect(await invitationRow(created.id)).toMatchObject({
      status: "DECLINED",
      tokenHash: created.row.tokenHash,
      expiresAt: created.row.expiresAt,
      sendCount: 1,
    });
    expect((await activityFor(org.id)).filter((entry) => entry.action === "invitation.resent")).toEqual([]);
  });

  it("re-inviting the address during a decline issues a fresh invitation, and leaves the declined one alone", async () => {
    const { org, created, declined, managed } = await declineThen((seeded, _id, email) =>
      inviteMember(seeded.contexts.OWNER, { email, role: "EMPLOYEE" }, { now: later(2 * MINUTE) }),
    );

    expect([declined, managed]).toEqual(["ok", "ok"]);
    const rows = await db().invitation.findMany({
      where: { organizationId: org.id, email: created.row.email },
      orderBy: { createdAt: "asc" },
    });
    // Not a resend of the declined one: that would have revived a refused invitation.
    expect(rows.map((row) => [row.status, row.sendCount])).toEqual([
      ["DECLINED", 1],
      ["PENDING", 1],
    ]);
    expect(rows[0]!.tokenHash).toBe(created.row.tokenHash);
  });
});