import { afterAll, describe, expect, it } from "vitest";

import { db } from "@/server/db/client";
import {
  changeMemberRole,
  leaveOrganization,
  listMembers,
  reactivateMember,
  removeMember,
  suspendMember,
  transferOwnership,
} from "@/server/organizations/members";
import { ROLES, type Role } from "@/server/rbac/roles";
import { loadTenantContext } from "@/server/tenant/context";

import {
  activeOwnerCount,
  activityFor,
  addMember,
  contextFor,
  createOrg,
  createUser,
  expectDomainError,
  memberState,
  outcomes,
  seedOrganization,
  snapshot,
} from "./support/tenancy";

/**
 * Stage 3 and the concurrency part of Stage 4: membership management through
 * the real services, against PostgreSQL.
 */

afterAll(async () => {
  await db().$disconnect();
});

describe("member directory", () => {
  it("shows owners and admins every member, including suspended and removed ones", async () => {
    const org = await seedOrganization();
    for (const role of ["OWNER", "ADMIN"] as const) {
      const members = await listMembers(org.contexts[role]);
      expect(members.map((member) => member.status).sort(), role).toEqual([
        "ACTIVE", "ACTIVE", "ACTIVE", "ACTIVE", "REMOVED", "SUSPENDED",
      ]);
    }
  });

  it("shows managers and employees active members only", async () => {
    const org = await seedOrganization();
    for (const role of ["MANAGER", "EMPLOYEE"] as const) {
      const members = await listMembers(org.contexts[role]);
      expect(members).toHaveLength(4);
      expect(members.every((member) => member.status === "ACTIVE"), role).toBe(true);
    }
  });

  it("marks the caller's own entry and exposes no credentials or user ids", async () => {
    const org = await seedOrganization();
    const members = await listMembers(org.contexts.MANAGER);

    expect(members.filter((member) => member.isSelf).map((member) => member.id)).toEqual([
      org.members.manager.memberId,
    ]);
    expect(Object.keys(members[0]!).sort()).toEqual(
      ["email", "id", "isSelf", "jobTitle", "joinedAt", "name", "role", "status"].sort(),
    );
  });
});

describe("role changes: every actor role x target role x new role, through the service", () => {
  // Same matrix as the unit tests, stated again so this file stands alone.
  const allowed: Record<Role, Record<Role, Role[]>> = {
    OWNER: {
      OWNER: ["ADMIN", "MANAGER", "EMPLOYEE"],
      ADMIN: ["OWNER", "MANAGER", "EMPLOYEE"],
      MANAGER: ["OWNER", "ADMIN", "EMPLOYEE"],
      EMPLOYEE: ["OWNER", "ADMIN", "MANAGER"],
    },
    ADMIN: { OWNER: [], ADMIN: [], MANAGER: ["EMPLOYEE"], EMPLOYEE: ["MANAGER"] },
    MANAGER: { OWNER: [], ADMIN: [], MANAGER: [], EMPLOYEE: [] },
    EMPLOYEE: { OWNER: [], ADMIN: [], MANAGER: [], EMPLOYEE: [] },
  };

  it.each(ROLES)("actor %s", async (actorRole) => {
    for (const targetRole of ROLES) {
      for (const newRole of ROLES) {
        // A fresh organization per case: its creator stays owner throughout,
        // so the last-owner rule never interferes with the role rules.
        const org = await createOrg(await createUser());
        const actor = await addMember(org.id, actorRole);
        const target = await addMember(org.id, targetRole);
        const context = await contextFor(actor, org.slug);
        const label = `${actorRole}: ${targetRole} -> ${newRole}`;

        const [result] = await outcomes([changeMemberRole(context, target.memberId, newRole)]);
        const expected = allowed[actorRole][targetRole].includes(newRole);

        expect(result === "ok", `${label} (got ${result})`).toBe(expected);
        expect((await memberState(target.memberId)).role, label).toBe(expected ? newRole : targetRole);
      }
    }
  }, 120_000);
});

describe("an admin cannot escalate", () => {
  it("cannot promote themselves, to any role", async () => {
    const org = await seedOrganization();
    for (const role of ROLES) {
      const [result] = await outcomes([changeMemberRole(org.contexts.ADMIN, org.members.admin.memberId, role)]);
      expect(result, role).toBe("self_action");
    }
    expect((await memberState(org.members.admin.memberId)).role).toBe("ADMIN");
  });

  it.each(["OWNER", "ADMIN"] as const)("cannot promote another member to %s", async (role) => {
    const org = await seedOrganization();
    for (const target of [org.members.manager, org.members.employee]) {
      await expectDomainError(
        changeMemberRole(org.contexts.ADMIN, target.memberId, role),
        "forbidden",
        "insufficient_role",
      );
    }
    expect((await memberState(org.members.manager.memberId)).role).toBe("MANAGER");
    expect((await memberState(org.members.employee.memberId)).role).toBe("EMPLOYEE");
  });

  it("cannot demote, suspend or remove the owner or another admin", async () => {
    const org = await seedOrganization();
    const otherAdmin = await addMember(org.id, "ADMIN");
    const before = await snapshot(org.id);

    for (const target of [org.members.owner, otherAdmin]) {
      await expectDomainError(changeMemberRole(org.contexts.ADMIN, target.memberId, "EMPLOYEE"), "forbidden", "insufficient_role");
      await expectDomainError(suspendMember(org.contexts.ADMIN, target.memberId), "forbidden", "insufficient_role");
      await expectDomainError(removeMember(org.contexts.ADMIN, target.memberId), "forbidden", "insufficient_role");
    }
    await expectDomainError(transferOwnership(org.contexts.ADMIN, org.members.admin.memberId), "forbidden", "insufficient_role");
    await expectDomainError(transferOwnership(org.contexts.ADMIN, org.members.manager.memberId), "forbidden", "insufficient_role");

    expect(await snapshot(org.id)).toEqual(before);
  });

  it("cannot keep authority that was taken away after their context was loaded", async () => {
    const org = await seedOrganization();
    const stale = org.contexts.ADMIN;
    await changeMemberRole(org.contexts.OWNER, org.members.admin.memberId, "EMPLOYEE");

    await expectDomainError(changeMemberRole(stale, org.members.employee.memberId, "MANAGER"), "forbidden", "insufficient_role");
    await expectDomainError(suspendMember(stale, org.members.employee.memberId), "forbidden", "insufficient_role");

    expect((await memberState(org.members.employee.memberId)).role).toBe("EMPLOYEE");
  });
});

describe("managers and employees cannot administer memberships", () => {
  it.each(["MANAGER", "EMPLOYEE"] as const)("%s: every operation on every member is refused", async (role) => {
    const org = await seedOrganization();
    const context = org.contexts[role];
    const before = await snapshot(org.id);
    const targets = Object.values(org.members);

    for (const target of targets) {
      const results = await outcomes([
        changeMemberRole(context, target.memberId, "EMPLOYEE"),
        changeMemberRole(context, target.memberId, "OWNER"),
        suspendMember(context, target.memberId),
        reactivateMember(context, target.memberId),
        removeMember(context, target.memberId),
        transferOwnership(context, target.memberId),
      ]);
      expect(results, `${role} on ${target.name}`).toEqual(Array(6).fill("insufficient_role"));
    }

    expect(await snapshot(org.id)).toEqual(before);
  });

  it("they learn nothing about whether a member id exists", async () => {
    const org = await seedOrganization();
    const real = await outcomes([suspendMember(org.contexts.EMPLOYEE, org.members.admin.memberId)]);
    const fake = await outcomes([suspendMember(org.contexts.EMPLOYEE, crypto.randomUUID())]);
    expect(real).toEqual(fake);
  });
});

describe("nobody manages their own membership", () => {
  it.each(["OWNER", "ADMIN"] as const)("%s cannot change, suspend or remove themselves", async (role) => {
    const org = await seedOrganization();
    // A second owner, so "last owner" is not what stops the owner.
    await addMember(org.id, "OWNER");
    const self = role === "OWNER" ? org.members.owner : org.members.admin;
    const before = await snapshot(org.id);

    const results = await outcomes([
      changeMemberRole(org.contexts[role], self.memberId, "EMPLOYEE"),
      suspendMember(org.contexts[role], self.memberId),
      removeMember(org.contexts[role], self.memberId),
    ]);

    expect(results).toEqual(["self_action", "self_action", "self_action"]);
    expect(await snapshot(org.id)).toEqual(before);
  });

  it("an owner cannot transfer ownership to themselves", async () => {
    const org = await seedOrganization();
    await expectDomainError(transferOwnership(org.contexts.OWNER, org.members.owner.memberId), "forbidden", "self_action");
  });
});

describe("suspending, reactivating and removing", () => {
  it("an owner can suspend and reactivate an admin; access follows immediately", async () => {
    const org = await seedOrganization();

    await suspendMember(org.contexts.OWNER, org.members.admin.memberId);
    expect(await loadTenantContext(org.members.admin.id, org.slug)).toBeNull();

    await reactivateMember(org.contexts.OWNER, org.members.admin.memberId);
    expect((await loadTenantContext(org.members.admin.id, org.slug))?.role).toBe("ADMIN");
  });

  it("an admin can suspend, reactivate and remove managers and employees", async () => {
    const org = await seedOrganization();

    await suspendMember(org.contexts.ADMIN, org.members.manager.memberId);
    await reactivateMember(org.contexts.ADMIN, org.members.manager.memberId);
    await removeMember(org.contexts.ADMIN, org.members.employee.memberId);

    expect(await memberState(org.members.manager.memberId)).toEqual({ role: "MANAGER", status: "ACTIVE" });
    expect(await memberState(org.members.employee.memberId)).toEqual({ role: "EMPLOYEE", status: "REMOVED" });
  });

  it("a removed member loses access but their row and history remain", async () => {
    const org = await seedOrganization();

    await removeMember(org.contexts.OWNER, org.members.manager.memberId);

    expect(await loadTenantContext(org.members.manager.id, org.slug)).toBeNull();
    const row = await db().organizationMember.findUniqueOrThrow({ where: { id: org.members.manager.memberId } });
    expect(row).toMatchObject({ status: "REMOVED", role: "MANAGER" });
    expect(row.removedAt).toBeInstanceOf(Date);
  });

  it("a suspended or removed member cannot act with a context they obtained earlier", async () => {
    const org = await seedOrganization();
    const stale = org.contexts.ADMIN;
    await suspendMember(org.contexts.OWNER, org.members.admin.memberId);
    const before = await snapshot(org.id);

    const results = await outcomes([
      suspendMember(stale, org.members.employee.memberId),
      changeMemberRole(stale, org.members.employee.memberId, "MANAGER"),
      leaveOrganization(stale),
    ]);

    expect(results).toEqual(Array(3).fill("organization_not_found"));
    expect(await snapshot(org.id)).toEqual(before);
  });

  it("enforces status preconditions", async () => {
    const org = await seedOrganization();
    const owner = org.contexts.OWNER;

    await expectDomainError(reactivateMember(owner, org.members.employee.memberId), "conflict", "member_not_suspended");
    await expectDomainError(suspendMember(owner, org.members.suspended.memberId), "conflict", "member_not_active");
    await expectDomainError(removeMember(owner, org.members.removed.memberId), "conflict", "member_already_removed");
    await expectDomainError(changeMemberRole(owner, org.members.removed.memberId, "MANAGER"), "conflict", "member_already_removed");
    await expectDomainError(changeMemberRole(owner, org.members.manager.memberId, "MANAGER"), "conflict", "no_change");
  });

  it("an unknown member id is reported as not found", async () => {
    const org = await seedOrganization();
    await expectDomainError(suspendMember(org.contexts.OWNER, crypto.randomUUID()), "not_found", "member_not_found");
  });
});

describe("the last active owner", () => {
  it("cannot leave", async () => {
    const org = await seedOrganization();
    await expectDomainError(leaveOrganization(org.contexts.OWNER), "conflict", "last_owner");
    expect(await activeOwnerCount(org.id)).toBe(1);
  });

  it("cannot be demoted, suspended or removed by anyone", async () => {
    const org = await seedOrganization();
    const before = await snapshot(org.id);

    for (const role of ROLES) {
      const results = await outcomes([
        changeMemberRole(org.contexts[role], org.members.owner.memberId, "ADMIN"),
        suspendMember(org.contexts[role], org.members.owner.memberId),
        removeMember(org.contexts[role], org.members.owner.memberId),
      ]);
      expect(results.every((result) => result !== "ok"), role).toBe(true);
    }

    expect(await snapshot(org.id)).toEqual(before);
    expect(await activeOwnerCount(org.id)).toBe(1);
  });

  it("is still protected when the other owner is suspended", async () => {
    const org = await seedOrganization();
    const second = await addMember(org.id, "OWNER", "SUSPENDED");

    // Only one ACTIVE owner exists, so that owner cannot leave...
    await expectDomainError(leaveOrganization(org.contexts.OWNER), "conflict", "last_owner");
    // ...but removing the suspended owner is fine: they were not counted.
    await removeMember(org.contexts.OWNER, second.memberId);
    expect(await activeOwnerCount(org.id)).toBe(1);
  });

  it("with a second active owner, one may demote the other, and then becomes the last", async () => {
    const org = await seedOrganization();
    const second = await addMember(org.id, "OWNER");
    const secondContext = await contextFor(second, org.slug);

    await changeMemberRole(org.contexts.OWNER, second.memberId, "ADMIN");

    expect(await activeOwnerCount(org.id)).toBe(1);
    // The demoted owner's earlier context no longer carries owner authority.
    await expectDomainError(changeMemberRole(secondContext, org.members.owner.memberId, "ADMIN"), "forbidden", "insufficient_role");
    await expectDomainError(leaveOrganization(org.contexts.OWNER), "conflict", "last_owner");
  });
});

describe("leaving an organization", () => {
  it.each(["ADMIN", "MANAGER", "EMPLOYEE"] as const)("%s can leave, and loses access", async (role) => {
    const org = await seedOrganization();
    const self = { ADMIN: org.members.admin, MANAGER: org.members.manager, EMPLOYEE: org.members.employee }[role];

    await leaveOrganization(org.contexts[role]);

    expect(await memberState(self.memberId)).toEqual({ role, status: "REMOVED" });
    expect(await loadTenantContext(self.id, org.slug)).toBeNull();
    expect((await activityFor(org.id)).at(-1)).toMatchObject({
      action: "member.left",
      actorMemberId: self.memberId,
      entityId: self.memberId,
      metadata: { role },
    });
  });

  it("an owner can leave when another active owner remains", async () => {
    const org = await seedOrganization();
    await addMember(org.id, "OWNER");

    await leaveOrganization(org.contexts.OWNER);

    expect(await activeOwnerCount(org.id)).toBe(1);
  });

  it("cannot be done twice", async () => {
    const org = await seedOrganization();
    await leaveOrganization(org.contexts.EMPLOYEE);
    await expectDomainError(leaveOrganization(org.contexts.EMPLOYEE), "not_found", "organization_not_found");
  });
});

describe("transferring ownership", () => {
  it.each(["ADMIN", "MANAGER", "EMPLOYEE"] as const)(
    "to a %s: they become owner, the previous owner becomes admin, atomically",
    async (role) => {
      const org = await seedOrganization();
      const target = { ADMIN: org.members.admin, MANAGER: org.members.manager, EMPLOYEE: org.members.employee }[role];

      await transferOwnership(org.contexts.OWNER, target.memberId);

      expect(await memberState(target.memberId)).toEqual({ role: "OWNER", status: "ACTIVE" });
      expect(await memberState(org.members.owner.memberId)).toEqual({ role: "ADMIN", status: "ACTIVE" });
      expect(await activeOwnerCount(org.id)).toBe(1);
      expect((await activityFor(org.id)).at(-1)).toEqual({
        action: "ownership.transferred",
        actorMemberId: org.members.owner.memberId,
        entityType: "member",
        entityId: target.memberId,
        metadata: {
          previousOwnerMemberId: org.members.owner.memberId,
          previousOwnerNewRole: "ADMIN",
          newOwnerPreviousRole: role,
        },
      });
    },
  );

  it("the previous owner's old context no longer has owner authority", async () => {
    const org = await seedOrganization();
    await transferOwnership(org.contexts.OWNER, org.members.admin.memberId);

    await expectDomainError(transferOwnership(org.contexts.OWNER, org.members.manager.memberId), "forbidden", "insufficient_role");
    await expectDomainError(changeMemberRole(org.contexts.OWNER, org.members.admin.memberId, "EMPLOYEE"), "forbidden", "insufficient_role");
  });

  it("is refused to a suspended, removed or unknown member", async () => {
    const org = await seedOrganization();
    const before = await snapshot(org.id);

    await expectDomainError(transferOwnership(org.contexts.OWNER, org.members.suspended.memberId), "conflict", "member_not_active");
    await expectDomainError(transferOwnership(org.contexts.OWNER, org.members.removed.memberId), "conflict", "member_not_active");
    await expectDomainError(transferOwnership(org.contexts.OWNER, crypto.randomUUID()), "not_found", "member_not_found");

    expect(await snapshot(org.id)).toEqual(before);
  });

  it("to an existing co-owner simply steps the caller down", async () => {
    const org = await seedOrganization();
    const second = await addMember(org.id, "OWNER");

    await transferOwnership(org.contexts.OWNER, second.memberId);

    expect(await memberState(org.members.owner.memberId)).toEqual({ role: "ADMIN", status: "ACTIVE" });
    expect(await activeOwnerCount(org.id)).toBe(1);
  });
});

describe("audit trail", () => {
  it("records each change with its actor, and nothing for refused attempts", async () => {
    const org = await seedOrganization();
    const start = (await activityFor(org.id)).length;

    await changeMemberRole(org.contexts.OWNER, org.members.employee.memberId, "MANAGER");
    await suspendMember(org.contexts.ADMIN, org.members.manager.memberId);
    await reactivateMember(org.contexts.ADMIN, org.members.manager.memberId);
    await removeMember(org.contexts.OWNER, org.members.manager.memberId);
    // Refused: must leave no trace.
    await outcomes([
      changeMemberRole(org.contexts.ADMIN, org.members.owner.memberId, "EMPLOYEE"),
      suspendMember(org.contexts.EMPLOYEE, org.members.admin.memberId),
      leaveOrganization(org.contexts.OWNER),
    ]);

    const entries = (await activityFor(org.id)).slice(start);
    expect(entries.map((entry) => [entry.action, entry.actorMemberId, entry.entityId, entry.metadata])).toEqual([
      ["member.role_changed", org.members.owner.memberId, org.members.employee.memberId, { from: "EMPLOYEE", to: "MANAGER" }],
      ["member.suspended", org.members.admin.memberId, org.members.manager.memberId, { role: "MANAGER" }],
      ["member.reactivated", org.members.admin.memberId, org.members.manager.memberId, { role: "MANAGER" }],
      ["member.removed", org.members.owner.memberId, org.members.manager.memberId, { role: "MANAGER" }],
    ]);
  });
});

describe("concurrency: invariants hold when operations race", () => {
  const ROUNDS = 8;

  it("two owners demoting each other at the same instant: exactly one succeeds", async () => {
    for (let round = 0; round < ROUNDS; round++) {
      const first = await createUser();
      const org = await createOrg(first);
      const second = await addMember(org.id, "OWNER");
      const [a, b] = await Promise.all([contextFor(first, org.slug), contextFor(second, org.slug)]);

      const results = await outcomes([
        changeMemberRole(a, second.memberId, "ADMIN"),
        changeMemberRole(b, org.owner.memberId, "ADMIN"),
      ]);

      expect(results.filter((result) => result === "ok"), `round ${round}: ${results}`).toHaveLength(1);
      expect(results.filter((result) => result !== "ok")).toEqual(["insufficient_role"]);
      expect(await activeOwnerCount(org.id), `round ${round}`).toBe(1);
    }
  }, 60_000);

  it("two owners leaving at the same instant: one leaves, one is told they are the last", async () => {
    for (let round = 0; round < ROUNDS; round++) {
      const first = await createUser();
      const org = await createOrg(first);
      const second = await addMember(org.id, "OWNER");
      const [a, b] = await Promise.all([contextFor(first, org.slug), contextFor(second, org.slug)]);

      const results = await outcomes([leaveOrganization(a), leaveOrganization(b)]);

      expect(results.sort(), `round ${round}`).toEqual(["last_owner", "ok"]);
      expect(await activeOwnerCount(org.id), `round ${round}`).toBe(1);
    }
  }, 60_000);

  it("an owner transferring to two people at once: one transfer wins, one owner results", async () => {
    for (let round = 0; round < ROUNDS; round++) {
      const owner = await createUser();
      const org = await createOrg(owner);
      const [x, y] = await Promise.all([addMember(org.id, "ADMIN"), addMember(org.id, "MANAGER")]);
      const context = await contextFor(owner, org.slug);

      const results = await outcomes([
        transferOwnership(context, x.memberId),
        transferOwnership(context, y.memberId),
      ]);

      expect(results.sort(), `round ${round}`).toEqual(["insufficient_role", "ok"]);
      expect(await activeOwnerCount(org.id), `round ${round}`).toBe(1);
      expect((await memberState(org.owner.memberId)).role).toBe("ADMIN");
    }
  }, 60_000);

  it("transfer racing with the new owner's removal never leaves the organization ownerless", async () => {
    for (let round = 0; round < ROUNDS; round++) {
      const owner = await createUser();
      const org = await createOrg(owner);
      const target = await addMember(org.id, "ADMIN");
      const coOwner = await addMember(org.id, "OWNER");
      const [ownerContext, coOwnerContext] = await Promise.all([
        contextFor(owner, org.slug),
        contextFor(coOwner, org.slug),
      ]);

      await outcomes([
        transferOwnership(ownerContext, target.memberId),
        removeMember(coOwnerContext, target.memberId),
        leaveOrganization(coOwnerContext),
      ]);

      expect(await activeOwnerCount(org.id), `round ${round}`).toBeGreaterThanOrEqual(1);
    }
  }, 60_000);

  it("three owners all trying to demote, suspend and remove each other: at least one owner survives", async () => {
    for (let round = 0; round < ROUNDS; round++) {
      const first = await createUser();
      const org = await createOrg(first);
      const others = await Promise.all([addMember(org.id, "OWNER"), addMember(org.id, "OWNER")]);
      const owners = [org.owner, ...others];
      const contexts = await Promise.all(owners.map((owner) => contextFor(owner, org.slug)));

      const operations: Promise<unknown>[] = [];
      contexts.forEach((context, actor) => {
        owners.forEach((target, index) => {
          if (index === actor) return;
          operations.push(changeMemberRole(context, target.memberId, "EMPLOYEE"));
          operations.push(suspendMember(context, target.memberId));
          operations.push(removeMember(context, target.memberId));
        });
        operations.push(leaveOrganization(context));
      });
      const results = await outcomes(operations);

      expect(results.filter((result) => result.startsWith("UNEXPECTED")), `round ${round}`).toEqual([]);
      expect(await activeOwnerCount(org.id), `round ${round}`).toBeGreaterThanOrEqual(1);
    }
  }, 120_000);

  it("an admin acting while being demoted: the change either happens before the demotion or not at all", async () => {
    for (let round = 0; round < ROUNDS; round++) {
      const owner = await createUser();
      const org = await createOrg(owner);
      const admin = await addMember(org.id, "ADMIN");
      const employee = await addMember(org.id, "EMPLOYEE");
      const [ownerContext, adminContext] = await Promise.all([
        contextFor(owner, org.slug),
        contextFor(admin, org.slug),
      ]);

      const [demotion, promotion] = await outcomes([
        changeMemberRole(ownerContext, admin.memberId, "EMPLOYEE"),
        changeMemberRole(adminContext, employee.memberId, "MANAGER"),
      ]);

      expect(demotion, `round ${round}`).toBe("ok");
      expect(["ok", "insufficient_role"], `round ${round}: ${promotion}`).toContain(promotion);
      const log = (await activityFor(org.id)).map((entry) => entry.entityId);
      if (promotion === "ok") {
        // The audit trail shows the promotion was committed first, while the
        // admin still held the role.
        expect(log.indexOf(employee.memberId)).toBeLessThan(log.indexOf(admin.memberId));
      } else {
        expect((await memberState(employee.memberId)).role).toBe("EMPLOYEE");
      }
    }
  }, 60_000);

  it("the audit trail has exactly one entry per successful change under contention", async () => {
    const org = await seedOrganization();
    const extra = await Promise.all(Array.from({ length: 6 }, () => addMember(org.id, "EMPLOYEE")));
    const start = (await activityFor(org.id)).length;

    const results = await outcomes(
      extra.flatMap((member) => [
        changeMemberRole(org.contexts.OWNER, member.memberId, "MANAGER"),
        changeMemberRole(org.contexts.ADMIN, member.memberId, "MANAGER"),
        suspendMember(org.contexts.ADMIN, member.memberId),
      ]),
    );

    expect(results.filter((result) => result.startsWith("UNEXPECTED"))).toEqual([]);
    const successes = results.filter((result) => result === "ok").length;
    expect((await activityFor(org.id)).length - start).toBe(successes);
  }, 60_000);
});
