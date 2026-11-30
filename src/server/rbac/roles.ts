/**
 * The role hierarchy and every rule about who may do what to whom.
 *
 * This module is pure: no database, no framework. The services load current
 * state inside a locked transaction and ask these functions for a decision,
 * so each rule exists in exactly one place and is exhaustively unit-tested.
 * Application code never compares roles directly.
 */
export const ROLES = ["OWNER", "ADMIN", "MANAGER", "EMPLOYEE"] as const;
export type Role = (typeof ROLES)[number];

export const MEMBER_STATUSES = ["ACTIVE", "SUSPENDED", "REMOVED"] as const;
export type MemberStatus = (typeof MEMBER_STATUSES)[number];

const RANK: Record<Role, number> = { OWNER: 4, ADMIN: 3, MANAGER: 2, EMPLOYEE: 1 };

export const roleLabels: Record<Role, string> = {
  OWNER: "Owner",
  ADMIN: "Admin",
  MANAGER: "Manager",
  EMPLOYEE: "Employee",
};

export function isRole(value: unknown): value is Role {
  return typeof value === "string" && (ROLES as readonly string[]).includes(value);
}

/** Strictly higher in the hierarchy. */
export function outranks(a: Role, b: Role): boolean {
  return RANK[a] > RANK[b];
}

/**
 * Roles an actor may give to someone else.
 * OWNER: any role, including OWNER. ADMIN: MANAGER and EMPLOYEE only.
 */
export function assignableRoles(actor: Role): readonly Role[] {
  if (actor === "OWNER") return ROLES;
  if (actor === "ADMIN") return ["MANAGER", "EMPLOYEE"];
  return [];
}

/**
 * Whether an actor may manage (change role, suspend, remove) a member who
 * currently holds `target`. OWNER may manage anyone, including other owners.
 * ADMIN may manage only members strictly below ADMIN.
 */
export function canManageRole(actor: Role, target: Role): boolean {
  if (actor === "OWNER") return true;
  if (actor === "ADMIN") return outranks("ADMIN", target);
  return false;
}

/**
 * Roles an actor may invite someone as.
 * OWNER: admin, manager, employee. ADMIN: manager, employee. Nobody can
 * invite an owner: ownership is only ever granted by an existing owner to an
 * existing member (role change or transfer), never to an email address.
 */
export function invitableRoles(actor: Role): readonly Role[] {
  return assignableRoles(actor).filter((role) => role !== "OWNER");
}

/** Whether `actor` may create, resend or revoke an invitation for `role`. */
export function canInviteAs(actor: Role, role: Role): boolean {
  return invitableRoles(actor).includes(role);
}

export type Denial =
  | "insufficient_role"
  | "self_action"
  | "last_owner"
  | "member_not_active"
  | "member_not_suspended"
  | "member_already_removed"
  | "no_change";

export type Decision = { allowed: true } | { allowed: false; reason: Denial };

const allow: Decision = { allowed: true };
const deny = (reason: Denial): Decision => ({ allowed: false, reason });

export interface MemberSnapshot {
  memberId: string;
  role: Role;
  status: MemberStatus;
}

export type MemberAction =
  | { type: "change_role"; newRole: Role }
  | { type: "suspend" }
  | { type: "reactivate" }
  | { type: "remove" };

/**
 * Ordinary membership management: one member acting on another.
 *
 * `activeOwnerCount` is the number of ACTIVE owners in the organization,
 * counted in the same transaction as the decision.
 */
export function decideMemberAction(input: {
  actor: MemberSnapshot;
  target: MemberSnapshot;
  action: MemberAction;
  activeOwnerCount: number;
}): Decision {
  const { actor, target, action, activeOwnerCount } = input;

  // An actor who is not active has no authority at all.
  if (actor.status !== "ACTIVE") return deny("insufficient_role");
  // Managers and employees cannot manage anyone.
  if (assignableRoles(actor.role).length === 0) return deny("insufficient_role");
  // Nobody manages their own membership this way. Leaving and transferring
  // ownership are separate, deliberate operations.
  if (actor.memberId === target.memberId) return deny("self_action");
  // The target's CURRENT role must be within the actor's reach.
  if (!canManageRole(actor.role, target.role)) return deny("insufficient_role");

  if (target.status === "REMOVED") return deny("member_already_removed");

  switch (action.type) {
    case "change_role": {
      // The NEW role must also be within reach: an admin cannot hand out
      // ADMIN or OWNER even to someone they are allowed to manage.
      if (!assignableRoles(actor.role).includes(action.newRole)) return deny("insufficient_role");
      if (action.newRole === target.role) return deny("no_change");
      if (removesActiveOwner(target) && activeOwnerCount <= 1) return deny("last_owner");
      return allow;
    }
    case "suspend": {
      if (target.status !== "ACTIVE") return deny("member_not_active");
      if (removesActiveOwner(target) && activeOwnerCount <= 1) return deny("last_owner");
      return allow;
    }
    case "reactivate": {
      if (target.status !== "SUSPENDED") return deny("member_not_suspended");
      return allow;
    }
    case "remove": {
      if (removesActiveOwner(target) && activeOwnerCount <= 1) return deny("last_owner");
      return allow;
    }
  }
}

const removesActiveOwner = (member: MemberSnapshot) =>
  member.role === "OWNER" && member.status === "ACTIVE";

/** A member removing themselves from the organization. */
export function decideLeave(input: { actor: MemberSnapshot; activeOwnerCount: number }): Decision {
  const { actor, activeOwnerCount } = input;
  if (actor.status !== "ACTIVE") return deny("member_not_active");
  if (actor.role === "OWNER" && activeOwnerCount <= 1) return deny("last_owner");
  return allow;
}

/**
 * An owner handing ownership to another active member. The target becomes
 * OWNER and the actor becomes ADMIN, atomically, so the organization always
 * keeps at least one active owner.
 */
export function decideOwnershipTransfer(input: {
  actor: MemberSnapshot;
  target: MemberSnapshot;
}): Decision {
  const { actor, target } = input;
  if (actor.status !== "ACTIVE" || actor.role !== "OWNER") return deny("insufficient_role");
  if (actor.memberId === target.memberId) return deny("self_action");
  if (target.status !== "ACTIVE") return deny("member_not_active");
  return allow;
}

/** The role a transferring owner is left with. */
export const ROLE_AFTER_TRANSFER: Role = "ADMIN";
