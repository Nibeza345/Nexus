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
  // Finance. Clients, invoices, payments and the overview are for owners,
  // admins and managers to see, and for owners and admins to change.
  // Everyone may file their own expenses; who may review a particular one
  // is decided per expense in rbac/finance.ts (never one's own).
  "finance:view",
  "clients:manage",
  "invoices:manage",
  "payments:record",
  "expenses:create",
  "expenses:view_all",
  "expenses:review",
  "expenses:pay",
  "expense_categories:manage",
  // Analytics. Every member has an analytics page; what it aggregates is
  // decided section by section from the permissions above and from project
  // visibility (see server/analytics/access.ts). This one permission covers
  // what is about other people rather than about records: the workforce
  // section, and workload broken down by assignee. Without it a member sees
  // only their own workload.
  "analytics:view_team",
  // The activity timeline. Every member has one; without this permission it
  // holds only entries about records they can already open (their projects
  // and tasks, their own expenses, and finance for those with finance:view).
  // With it, the whole organization's history, administration included.
  "activity:view_all",
] as const;

export type Permission = (typeof PERMISSIONS)[number];

const EVERY_MEMBER: readonly Permission[] = [
  "organization:view",
  "members:view",
  "employees:view",
  "departments:view",
  "expenses:create",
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
    "finance:view",
    "clients:manage",
    "invoices:manage",
    "payments:record",
    "expenses:view_all",
    "expenses:review",
    "expenses:pay",
    "expense_categories:manage",
    "analytics:view_team",
    "activity:view_all",
  ]),
  MANAGER: new Set<Permission>([...EVERY_MEMBER, "finance:view", "expenses:view_all", "expenses:review", "analytics:view_team"]),
  EMPLOYEE: new Set(EVERY_MEMBER),
};

export function can(role: Role, permission: Permission): boolean {
  return ROLE_PERMISSIONS[role].has(permission);
}
