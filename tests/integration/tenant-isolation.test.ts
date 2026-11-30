import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { db } from "@/server/db/client";
import { DomainError, domainErrorReasons } from "@/server/errors";
import * as invitationService from "@/server/organizations/invitations";
import * as memberService from "@/server/organizations/members";
import * as organizationService from "@/server/organizations/organizations";
import { ROLES } from "@/server/rbac/roles";
import { loadTenantContext, type TenantContext } from "@/server/tenant/context";

import {
  addMember,
  createUser,
  outcomes,
  seedOrganization,
  snapshot,
  type SeededOrganization,
} from "./support/tenancy";

/**
 * Stage 4: cross-tenant adversarial tests.
 *
 * Two organizations, "victim" and "attacker", each with a member of every
 * role. Every tenant-scoped operation is attempted by each attacker role
 * against the victim's ids. Nothing may be read and nothing may change.
 */

let victim: SeededOrganization;
let attacker: SeededOrganization;

beforeAll(async () => {
  [victim, attacker] = await Promise.all([seedOrganization(), seedOrganization()]);
});

afterAll(async () => {
  await db().$disconnect();
});

const settings = { name: "Hijacked", brandColor: "#000000", currency: "EUR", timezone: "UTC" };

/**
 * Every tenant-scoped operation, given a context and a target member id.
 * The completeness test below fails if a service gains an export that is
 * not listed here, so a new operation cannot ship without isolation tests.
 */
const operations: Record<string, (context: TenantContext, memberId: string, slug: string) => Promise<unknown>> = {
  // organizations.ts
  getOrganizationSettings: (context) => organizationService.getOrganizationSettings(context),
  getMembershipCounts: (context) => organizationService.getMembershipCounts(context),
  updateOrganizationSettings: (context) => organizationService.updateOrganizationSettings(context, settings),
  deleteOrganization: (context, _memberId, slug) => organizationService.deleteOrganization(context, slug),
  // members.ts
  listMembers: (context) => memberService.listMembers(context),
  changeMemberRole: (context, memberId) => memberService.changeMemberRole(context, memberId, "EMPLOYEE"),
  suspendMember: (context, memberId) => memberService.suspendMember(context, memberId),
  reactivateMember: (context, memberId) => memberService.reactivateMember(context, memberId),
  removeMember: (context, memberId) => memberService.removeMember(context, memberId),
  transferOwnership: (context, memberId) => memberService.transferOwnership(context, memberId),
  leaveOrganization: (context) => memberService.leaveOrganization(context),
  // invitations.ts. `memberId` stands for an invitation id in these three.
  listInvitations: (context) => invitationService.listInvitations(context),
  inviteMember: (context) =>
    invitationService.inviteMember(context, { email: `isolation-${Date.now()}-${Math.random()}@example.test`, role: "EMPLOYEE" }),
  resendInvitation: (context, invitationId) =>
    invitationService.resendInvitation(context, invitationId, { now: new Date(Date.now() + 120_000) }),
  revokeInvitation: (context, invitationId) => invitationService.revokeInvitation(context, invitationId),
};

/** Operations that take no tenant context because they are not tenant-scoped. */
const notTenantScoped = new Set([
  "createOrganization",
  "createOrganizationForClient",
  "listOrganizationsForUser",
  // The recipient's side of an invitation: the caller is not a member yet,
  // so there is no context. The token selects the invitation, and with it the
  // organization. Their isolation is tested in invitations.test.ts.
  "previewInvitation",
  "invitedEmailFor",
  "acceptInvitation",
  "declineInvitation",
]);

describe("coverage", () => {
  it("every exported service function is either exercised here or declared not tenant-scoped", () => {
    const exported = [
      ...Object.entries(organizationService),
      ...Object.entries(memberService),
      ...Object.entries(invitationService),
    ]
      .filter(([, value]) => typeof value === "function")
      .map(([name]) => name);

    const unaccounted = exported.filter((name) => !(name in operations) && !notTenantScoped.has(name));
    expect(unaccounted, "add these to `operations` in this file").toEqual([]);
    expect(exported.length).toBeGreaterThanOrEqual(21);
  });
});

describe("an attacker's context only ever reaches the attacker's organization", () => {
  it.each(ROLES)("attacker %s: reads return the attacker's data, never the victim's", async (role) => {
    const context = attacker.contexts[role];
    const victimIds = new Set(Object.values(victim.members).map((member) => member.memberId));
    const victimEmails = new Set(Object.values(victim.members).map((member) => member.email));

    const members = await memberService.listMembers(context);
    const organization = await organizationService.getOrganizationSettings(context);
    const counts = await organizationService.getMembershipCounts(context);

    expect(members.some((member) => victimIds.has(member.id) || victimEmails.has(member.email))).toBe(false);
    expect(organization.slug).toBe(attacker.slug);
    expect(counts.active).toBe(4);
  });

  it.each(ROLES)(
    "attacker %s: every write aimed at a victim member id is refused and changes nothing",
    async (role) => {
      const context = attacker.contexts[role];
      const before = await snapshot(victim.id);
      const attackerBefore = await snapshot(attacker.id);
      const writes = ["changeMemberRole", "suspendMember", "reactivateMember", "removeMember", "transferOwnership"];

      for (const target of Object.values(victim.members)) {
        const results = await outcomes(
          writes.map((name) => operations[name]!(context, target.memberId, victim.slug)),
        );
        for (const [index, result] of results.entries()) {
          // An owner or admin gets "member not found": to them a victim id is
          // indistinguishable from one that does not exist. Lower roles are
          // stopped earlier, before the id is even looked up.
          const expected = ["OWNER", "ADMIN"].includes(role) && writes[index] !== "transferOwnership"
            ? "member_not_found"
            : role === "OWNER"
              ? "member_not_found"
              : "insufficient_role";
          expect(result, `${role} ${writes[index]} on victim ${target.name}`).toBe(expected);
        }
      }

      expect(await snapshot(victim.id)).toEqual(before);
      // And the attempts did not corrupt the attacker's own organization.
      expect(await snapshot(attacker.id)).toEqual(attackerBefore);
    },
  );

  it.each(ROLES)(
    "attacker %s: the victim's invitations cannot be listed, resent or revoked, and inviting lands at home",
    async (role) => {
      const context = attacker.contexts[role];
      const email = `victim-invitee-${role.toLowerCase()}-${Date.now()}@example.test`;
      await invitationService.inviteMember(victim.contexts.OWNER, { email, role: "EMPLOYEE" });
      const target = await db().invitation.findFirstOrThrow({ where: { organizationId: victim.id, email } });
      const privileged = ["OWNER", "ADMIN"].includes(role);

      const results = await outcomes([
        operations.resendInvitation!(context, target.id, victim.slug),
        operations.revokeInvitation!(context, target.id, victim.slug),
      ]);
      const expected = privileged ? "invitation_not_found" : "insufficient_role";
      expect(results).toEqual([expected, expected]);
      expect(await db().invitation.findUniqueOrThrow({ where: { id: target.id } })).toEqual(target);

      if (privileged) {
        const listed = await invitationService.listInvitations(context);
        expect(listed.some((item) => item.id === target.id || item.email === email)).toBe(false);
        // An invitation issued with the attacker's context belongs to the
        // attacker's organization. There is no parameter that could say otherwise.
        const victimCount = await db().invitation.count({ where: { organizationId: victim.id } });
        await operations.inviteMember!(context, "", victim.slug);
        expect(await db().invitation.count({ where: { organizationId: victim.id } })).toBe(victimCount);
      }
    },
  );

  it("an attacker owner cannot delete the victim by confirming the victim's slug", async () => {
    const before = await snapshot(victim.id);

    const [result] = await outcomes([
      organizationService.deleteOrganization(attacker.contexts.OWNER, victim.slug),
    ]);

    expect(result).toBe("confirmation_mismatch");
    expect(await snapshot(victim.id)).toEqual(before);
    expect((await snapshot(attacker.id)).organization.deletedAt).toBeNull();
  });

  it("settings updates land on the caller's own organization only", async () => {
    const before = await snapshot(victim.id);
    const own = await seedOrganization();

    await organizationService.updateOrganizationSettings(own.contexts.OWNER, settings);

    expect(await snapshot(victim.id)).toEqual(before);
    expect((await snapshot(own.id)).organization.name).toBe("Hijacked");
  });
});

describe("the organization slug is not a credential", () => {
  it("no attacker can obtain a context for the victim by naming its slug or id", async () => {
    for (const member of Object.values(attacker.members)) {
      for (const key of [victim.slug, victim.id, victim.slug.toUpperCase(), ` ${victim.slug}`, `${victim.slug}/`]) {
        expect(await loadTenantContext(member.id, key), `${member.name} with ${key}`).toBeNull();
      }
    }
  });

  it("a user who belongs to both organizations holds two separate contexts", async () => {
    const both = await createUser("Dual Member");
    const inVictim = await addMember(victim.id, "EMPLOYEE", "ACTIVE", both);
    const inAttacker = await addMember(attacker.id, "ADMIN", "ACTIVE", both);
    const [victimContext, attackerContext] = await Promise.all([
      loadTenantContext(both.id, victim.slug),
      loadTenantContext(both.id, attacker.slug),
    ]);
    const before = await snapshot(victim.id);

    expect([victimContext!.role, attackerContext!.role]).toEqual(["EMPLOYEE", "ADMIN"]);

    // Admin authority in one organization is worth nothing in the other:
    // with the admin context, victim ids are not found...
    const viaAdminContext = await outcomes([
      memberService.suspendMember(attackerContext!, victim.members.employee.memberId),
      memberService.changeMemberRole(attackerContext!, inVictim.memberId, "ADMIN"),
    ]);
    expect(viaAdminContext).toEqual(["member_not_found", "member_not_found"]);

    // ...and with the victim context, they are only an employee there.
    const viaEmployeeContext = await outcomes([
      memberService.suspendMember(victimContext!, victim.members.employee.memberId),
      memberService.changeMemberRole(victimContext!, inVictim.memberId, "ADMIN"),
      organizationService.updateOrganizationSettings(victimContext!, settings),
    ]);
    expect(viaEmployeeContext).toEqual(["insufficient_role", "insufficient_role", "insufficient_role"]);

    expect(await snapshot(victim.id)).toEqual(before);
    expect((await db().organizationMember.findUniqueOrThrow({ where: { id: inAttacker.memberId } })).role).toBe("ADMIN");
  });

  it("their own membership id from one organization is not usable in the other", async () => {
    const both = await createUser();
    const inVictim = await addMember(victim.id, "EMPLOYEE", "ACTIVE", both);
    await addMember(attacker.id, "EMPLOYEE", "ACTIVE", both);

    const [result] = await outcomes([
      memberService.changeMemberRole(attacker.contexts.OWNER, inVictim.memberId, "OWNER"),
    ]);

    expect(result).toBe("member_not_found");
    expect((await db().organizationMember.findUniqueOrThrow({ where: { id: inVictim.memberId } })).role).toBe("EMPLOYEE");
  });
});

describe("suspended and removed members", () => {
  it("cannot obtain a context, so no operation is reachable", async () => {
    for (const member of [victim.members.suspended, victim.members.removed]) {
      expect(await loadTenantContext(member.id, victim.slug)).toBeNull();
    }
  });

  it("an outsider with no memberships cannot obtain a context for either organization", async () => {
    const outsider = await createUser();
    expect(await loadTenantContext(outsider.id, victim.slug)).toBeNull();
    expect(await loadTenantContext(outsider.id, attacker.slug)).toBeNull();
    expect(await organizationService.listOrganizationsForUser(outsider.id)).toEqual([]);
  });
});

describe("failures carry no database detail", () => {
  it("every refusal is a DomainError with a reason from the closed list and nothing else", async () => {
    const context = attacker.contexts.ADMIN;
    const failures = await Promise.allSettled([
      memberService.suspendMember(context, victim.members.owner.memberId),
      memberService.changeMemberRole(context, attacker.members.owner.memberId, "EMPLOYEE"),
      memberService.changeMemberRole(context, "not-a-uuid", "EMPLOYEE"),
      organizationService.deleteOrganization(context, attacker.slug),
      organizationService.createOrganization(attacker.members.admin.id, { name: "X", slug: "api" }),
      organizationService.createOrganization(attacker.members.admin.id, { name: "Dup", slug: victim.slug }),
    ]);

    for (const [index, failure] of failures.entries()) {
      expect(failure.status, `case ${index}`).toBe("rejected");
      const error = (failure as PromiseRejectedResult).reason as Error;
      // A malformed id may surface as a database error; that is handled at
      // the action boundary. Everything else must be a DomainError.
      if (index === 2) continue;
      expect(error, `case ${index}`).toBeInstanceOf(DomainError);
      expect(domainErrorReasons).toContain((error as DomainError).reason);
      expect(error.message).toMatch(/^(not_found|forbidden|conflict|invalid): [a-z_]+$/);
      expect(error.message).not.toMatch(/prisma|select|insert|uuid|organization_members|P20\d\d/i);
    }
  });
});
