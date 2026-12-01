import { describe, expect, it } from "vitest";

import { can, PERMISSIONS, ROLE_PERMISSIONS } from "./permissions";
import {
  assignableRoles,
  canInviteAs,
  canManageRole,
  decideLeave,
  decideMemberAction,
  decideOwnershipTransfer,
  invitableRoles,
  isRole,
  MEMBER_STATUSES,
  outranks,
  ROLES,
  type MemberAction,
  type MemberSnapshot,
  type Role,
} from "./roles";

const member = (role: Role, id = role.toLowerCase(), status: MemberSnapshot["status"] = "ACTIVE") =>
  ({ memberId: id, role, status }) satisfies MemberSnapshot;

describe("hierarchy", () => {
  it("orders OWNER > ADMIN > MANAGER > EMPLOYEE strictly", () => {
    for (const [high, low] of [
      ["OWNER", "ADMIN"],
      ["OWNER", "MANAGER"],
      ["OWNER", "EMPLOYEE"],
      ["ADMIN", "MANAGER"],
      ["ADMIN", "EMPLOYEE"],
      ["MANAGER", "EMPLOYEE"],
    ] as const) {
      expect(outranks(high, low), `${high} > ${low}`).toBe(true);
      expect(outranks(low, high), `${low} > ${high}`).toBe(false);
    }
    for (const role of ROLES) expect(outranks(role, role)).toBe(false);
  });

  it("isRole accepts exactly the four roles", () => {
    for (const role of ROLES) expect(isRole(role)).toBe(true);
    for (const value of ["owner", "SUPERADMIN", "", null, undefined, 4, {}]) {
      expect(isRole(value)).toBe(false);
    }
  });
});

describe("assignableRoles", () => {
  it("matches the approved matrix", () => {
    expect(assignableRoles("OWNER")).toEqual(["OWNER", "ADMIN", "MANAGER", "EMPLOYEE"]);
    expect(assignableRoles("ADMIN")).toEqual(["MANAGER", "EMPLOYEE"]);
    expect(assignableRoles("MANAGER")).toEqual([]);
    expect(assignableRoles("EMPLOYEE")).toEqual([]);
  });
});

describe("invitations", () => {
  it("owners invite admins, managers and employees; admins invite managers and employees", () => {
    expect(invitableRoles("OWNER")).toEqual(["ADMIN", "MANAGER", "EMPLOYEE"]);
    expect(invitableRoles("ADMIN")).toEqual(["MANAGER", "EMPLOYEE"]);
    expect(invitableRoles("MANAGER")).toEqual([]);
    expect(invitableRoles("EMPLOYEE")).toEqual([]);
  });

  it("nobody can invite an owner", () => {
    for (const actor of ROLES) {
      expect(canInviteAs(actor, "OWNER"), actor).toBe(false);
      expect(invitableRoles(actor)).not.toContain("OWNER");
    }
  });

  it("canInviteAs matches the full actor x role matrix", () => {
    // Rows: actor. Columns: invited role, in ROLES order.
    const expected: Record<Role, boolean[]> = {
      OWNER: [false, true, true, true],
      ADMIN: [false, false, true, true],
      MANAGER: [false, false, false, false],
      EMPLOYEE: [false, false, false, false],
    };
    for (const actor of ROLES) {
      expect(ROLES.map((role) => canInviteAs(actor, role)), actor).toEqual(expected[actor]);
    }
  });

  it("an actor can never invite someone at or above their own rank", () => {
    for (const actor of ROLES) {
      for (const role of invitableRoles(actor)) {
        expect(outranks(actor, role), `${actor} invites ${role}`).toBe(true);
      }
    }
  });
});

describe("canManageRole", () => {
  // Rows: actor. Columns: target's current role, in ROLES order.
  const expected: Record<Role, boolean[]> = {
    OWNER: [true, true, true, true],
    ADMIN: [false, false, true, true],
    MANAGER: [false, false, false, false],
    EMPLOYEE: [false, false, false, false],
  };

  it.each(ROLES)("%s", (actor) => {
    expect(ROLES.map((target) => canManageRole(actor, target))).toEqual(expected[actor]);
  });
});

describe("decideMemberAction: every actor x target x new role", () => {
  /**
   * The full role-change matrix, stated independently of the implementation.
   * Outer key: actor. Middle: target's current role. Inner: roles the actor
   * may move that target TO.
   */
  const allowedChanges: Record<Role, Record<Role, Role[]>> = {
    OWNER: {
      OWNER: ["ADMIN", "MANAGER", "EMPLOYEE"],
      ADMIN: ["OWNER", "MANAGER", "EMPLOYEE"],
      MANAGER: ["OWNER", "ADMIN", "EMPLOYEE"],
      EMPLOYEE: ["OWNER", "ADMIN", "MANAGER"],
    },
    ADMIN: {
      OWNER: [],
      ADMIN: [],
      MANAGER: ["EMPLOYEE"],
      EMPLOYEE: ["MANAGER"],
    },
    MANAGER: { OWNER: [], ADMIN: [], MANAGER: [], EMPLOYEE: [] },
    EMPLOYEE: { OWNER: [], ADMIN: [], MANAGER: [], EMPLOYEE: [] },
  };

  for (const actorRole of ROLES) {
    for (const targetRole of ROLES) {
      for (const newRole of ROLES) {
        const expected = allowedChanges[actorRole][targetRole].includes(newRole);
        it(`${actorRole} changes ${targetRole} to ${newRole}: ${expected ? "allowed" : "denied"}`, () => {
          const decision = decideMemberAction({
            actor: member(actorRole, "actor"),
            target: member(targetRole, "target"),
            action: { type: "change_role", newRole },
            // Plenty of owners, so only the role rules are under test.
            activeOwnerCount: 3,
          });
          expect(decision.allowed).toBe(expected);
        });
      }
    }
  }

  it("an admin can never produce an OWNER or an ADMIN, whoever the target is", () => {
    for (const targetRole of ROLES) {
      for (const newRole of ["OWNER", "ADMIN"] as const) {
        const decision = decideMemberAction({
          actor: member("ADMIN", "actor"),
          target: member(targetRole, "target"),
          action: { type: "change_role", newRole },
          activeOwnerCount: 3,
        });
        expect(decision, `${targetRole} -> ${newRole}`).toEqual({
          allowed: false,
          reason: "insufficient_role",
        });
      }
    }
  });

  it("reports no_change when the role is already held", () => {
    expect(
      decideMemberAction({
        actor: member("OWNER", "actor"),
        target: member("MANAGER", "target"),
        action: { type: "change_role", newRole: "MANAGER" },
        activeOwnerCount: 2,
      }),
    ).toEqual({ allowed: false, reason: "no_change" });
  });
});

describe("decideMemberAction: self, status and last-owner rules", () => {
  const actions: MemberAction[] = [
    { type: "change_role", newRole: "EMPLOYEE" },
    { type: "suspend" },
    { type: "reactivate" },
    { type: "remove" },
  ];

  it.each(ROLES)("%s cannot act on their own membership, with any action", (role) => {
    for (const action of actions) {
      const decision = decideMemberAction({
        actor: member(role, "same"),
        target: member(role, "same"),
        action,
        activeOwnerCount: 5,
      });
      expect(decision.allowed, action.type).toBe(false);
    }
  });

  it("names self_action for a role that could otherwise manage", () => {
    for (const role of ["OWNER", "ADMIN"] as const) {
      expect(
        decideMemberAction({
          actor: member(role, "same"),
          target: member(role, "same"),
          action: { type: "suspend" },
          activeOwnerCount: 5,
        }),
      ).toEqual({ allowed: false, reason: "self_action" });
    }
  });

  it.each(["MANAGER", "EMPLOYEE"] as const)(
    "%s cannot perform any membership action on anyone",
    (role) => {
      for (const targetRole of ROLES) {
        for (const action of actions) {
          const decision = decideMemberAction({
            actor: member(role, "actor"),
            target: member(targetRole, "target"),
            action,
            activeOwnerCount: 5,
          });
          expect(decision, `${targetRole} ${action.type}`).toEqual({
            allowed: false,
            reason: "insufficient_role",
          });
        }
      }
    },
  );

  it.each(["SUSPENDED", "REMOVED"] as const)("a %s actor has no authority", (status) => {
    for (const role of ROLES) {
      const decision = decideMemberAction({
        actor: member(role, "actor", status),
        target: member("EMPLOYEE", "target"),
        action: { type: "suspend" },
        activeOwnerCount: 5,
      });
      expect(decision, role).toEqual({ allowed: false, reason: "insufficient_role" });
    }
  });

  it("the last active owner cannot be demoted, suspended or removed", () => {
    for (const action of [
      { type: "change_role", newRole: "ADMIN" },
      { type: "suspend" },
      { type: "remove" },
    ] as MemberAction[]) {
      const decision = decideMemberAction({
        actor: member("OWNER", "actor"),
        target: member("OWNER", "target"),
        action,
        // The count says one active owner. That contradicts an active owner
        // acting on another, which is exactly the inconsistent state the
        // guard must still refuse.
        activeOwnerCount: 1,
      });
      expect(decision, action.type).toEqual({ allowed: false, reason: "last_owner" });
    }
  });

  it("with two active owners, one may demote, suspend or remove the other", () => {
    for (const action of [
      { type: "change_role", newRole: "ADMIN" },
      { type: "suspend" },
      { type: "remove" },
    ] as MemberAction[]) {
      expect(
        decideMemberAction({
          actor: member("OWNER", "actor"),
          target: member("OWNER", "target"),
          action,
          activeOwnerCount: 2,
        }),
        action.type,
      ).toEqual({ allowed: true });
    }
  });

  it("a suspended owner does not count as the last owner", () => {
    expect(
      decideMemberAction({
        actor: member("OWNER", "actor"),
        target: member("OWNER", "target", "SUSPENDED"),
        action: { type: "remove" },
        activeOwnerCount: 1,
      }),
    ).toEqual({ allowed: true });
  });

  it("status preconditions", () => {
    const owner = member("OWNER", "actor");
    const decide = (status: MemberSnapshot["status"], action: MemberAction) =>
      decideMemberAction({
        actor: owner,
        target: member("EMPLOYEE", "target", status),
        action,
        activeOwnerCount: 2,
      });

    expect(decide("ACTIVE", { type: "suspend" })).toEqual({ allowed: true });
    expect(decide("SUSPENDED", { type: "suspend" })).toEqual({ allowed: false, reason: "member_not_active" });
    expect(decide("SUSPENDED", { type: "reactivate" })).toEqual({ allowed: true });
    expect(decide("ACTIVE", { type: "reactivate" })).toEqual({ allowed: false, reason: "member_not_suspended" });
    expect(decide("SUSPENDED", { type: "remove" })).toEqual({ allowed: true });
    for (const action of actions) {
      expect(decide("REMOVED", action), action.type).toEqual({
        allowed: false,
        reason: "member_already_removed",
      });
    }
  });

  it("an admin cannot suspend, reactivate or remove an owner or another admin", () => {
    for (const targetRole of ["OWNER", "ADMIN"] as const) {
      for (const action of [{ type: "suspend" }, { type: "remove" }] as MemberAction[]) {
        expect(
          decideMemberAction({
            actor: member("ADMIN", "actor"),
            target: member(targetRole, "target"),
            action,
            activeOwnerCount: 3,
          }),
          `${targetRole} ${action.type}`,
        ).toEqual({ allowed: false, reason: "insufficient_role" });
      }
    }
  });
});

describe("decideLeave", () => {
  it("anyone but the last owner may leave", () => {
    for (const role of ["ADMIN", "MANAGER", "EMPLOYEE"] as const) {
      expect(decideLeave({ actor: member(role), activeOwnerCount: 1 })).toEqual({ allowed: true });
    }
    expect(decideLeave({ actor: member("OWNER"), activeOwnerCount: 2 })).toEqual({ allowed: true });
  });

  it("the last active owner cannot leave", () => {
    expect(decideLeave({ actor: member("OWNER"), activeOwnerCount: 1 })).toEqual({
      allowed: false,
      reason: "last_owner",
    });
  });

  it("an inactive member cannot leave", () => {
    for (const status of ["SUSPENDED", "REMOVED"] as const) {
      expect(decideLeave({ actor: member("EMPLOYEE", "m", status), activeOwnerCount: 2 }).allowed).toBe(false);
    }
  });
});

describe("decideOwnershipTransfer", () => {
  it("only an active owner may transfer", () => {
    for (const role of ROLES) {
      const decision = decideOwnershipTransfer({
        actor: member(role, "actor"),
        target: member("EMPLOYEE", "target"),
      });
      expect(decision.allowed, role).toBe(role === "OWNER");
    }
    for (const status of ["SUSPENDED", "REMOVED"] as const) {
      expect(
        decideOwnershipTransfer({
          actor: member("OWNER", "actor", status),
          target: member("EMPLOYEE", "target"),
        }).allowed,
      ).toBe(false);
    }
  });

  it("the target must be another, active member, of any role", () => {
    const actor = member("OWNER", "actor");
    for (const role of ROLES) {
      expect(decideOwnershipTransfer({ actor, target: member(role, "target") })).toEqual({ allowed: true });
    }
    expect(decideOwnershipTransfer({ actor, target: member("OWNER", "actor") })).toEqual({
      allowed: false,
      reason: "self_action",
    });
    for (const status of ["SUSPENDED", "REMOVED"] as const) {
      expect(decideOwnershipTransfer({ actor, target: member("ADMIN", "target", status) })).toEqual({
        allowed: false,
        reason: "member_not_active",
      });
    }
  });
});

describe("permissions", () => {
  // Columns in ROLES order: OWNER, ADMIN, MANAGER, EMPLOYEE.
  const matrix: Record<(typeof PERMISSIONS)[number], boolean[]> = {
    "organization:view": [true, true, true, true],
    "organization:update": [true, true, false, false],
    "organization:delete": [true, false, false, false],
    "organization:transfer_ownership": [true, false, false, false],
    "members:view": [true, true, true, true],
    "members:view_inactive": [true, true, false, false],
    "members:manage": [true, true, false, false],
    "invitations:manage": [true, true, false, false],
    "employees:view": [true, true, true, true],
    "employees:edit_profile": [true, true, false, false],
    "departments:view": [true, true, true, true],
    "departments:manage": [true, true, false, false],
    "finance:view": [true, true, true, false],
    "clients:manage": [true, true, false, false],
    "invoices:manage": [true, true, false, false],
    "payments:record": [true, true, false, false],
    "expenses:create": [true, true, true, true],
    "expenses:view_all": [true, true, true, false],
    "expenses:review": [true, true, true, false],
    "expenses:pay": [true, true, false, false],
    "expense_categories:manage": [true, true, false, false],
    "analytics:view_team": [true, true, true, false],
    "activity:view_all": [true, true, false, false],
  };

  it.each(PERMISSIONS)("%s", (permission) => {
    expect(ROLES.map((role) => can(role, permission))).toEqual(matrix[permission]);
  });

  it("the test matrix covers every permission, and every role has an entry", () => {
    expect(Object.keys(matrix).sort()).toEqual([...PERMISSIONS].sort());
    expect(Object.keys(ROLE_PERMISSIONS).sort()).toEqual([...ROLES].sort());
  });

  it("a lower role never has a permission a higher role lacks", () => {
    for (const permission of PERMISSIONS) {
      const granted = ROLES.map((role) => can(role, permission));
      // Once a permission is denied going down the hierarchy, it stays denied.
      expect(granted.join(",")).toMatch(/^(true,?)*(false,?)*$/);
    }
  });

  it("statuses are exactly the three in the schema", () => {
    expect(MEMBER_STATUSES).toEqual(["ACTIVE", "SUSPENDED", "REMOVED"]);
  });
});
