import type { Role } from "./roles";

/**
 * What each role may do at the organization level.
 *
 * Only permissions that are enforced by shipped code are listed; later
 * milestones add theirs (projects, tasks, finance) alongside the features.
 * `members:manage` and `invitations:manage` are gates, not grants: who may
 * be managed, and which roles may be assigned or invited, is decided per
 * target by the rules in roles.ts.
 */
export const PERMISSIONS = [
  "organization:view",
  "organization:update",
  "organization:delete",
  "organization:transfer_ownership",
  "members:view",
  "members:view_inactive",
  "members:manage",
  "invitations:manage",
  // The directory is the member list with work profiles: everyone may read
  // it. Changing it, and managing departments, is for owners and admins.
  "employees:view",
  "employees:edit_profile",
  "departments:view",
  "departments:manage",
] as const;

export type Permission = (typeof PERMISSIONS)[number];

const EVERY_MEMBER: readonly Permission[] = [
  "organization:view",
  "members:view",
  "employees:view",
  "departments:view",
];

export const ROLE_PERMISSIONS: Record<Role, ReadonlySet<Permission>> = {
  OWNER: new Set(PERMISSIONS),
  ADMIN: new Set<Permission>([
    ...EVERY_MEMBER,
    "organization:update",
    "members:view_inactive",
    "members:manage",
    "invitations:manage",
    "employees:edit_profile",
    "departments:manage",
  ]),
  MANAGER: new Set(EVERY_MEMBER),
  EMPLOYEE: new Set(EVERY_MEMBER),
};

export function can(role: Role, permission: Permission): boolean {
  return ROLE_PERMISSIONS[role].has(permission);
}
