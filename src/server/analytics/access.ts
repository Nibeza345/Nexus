import { can } from "@/server/rbac/permissions";
import { seesAllProjects } from "@/server/rbac/projects";
import type { Role } from "@/server/rbac/roles";

/**
 * What the analytics module may aggregate for a role.
 *
 * Analytics has no rules of its own. Every entry below is derived from a rule
 * that already governs the underlying records, so an aggregate can never
 * include a record its viewer could not open:
 *
 *                              OWNER   ADMIN   MANAGER              EMPLOYEE
 *  Projects and their tasks    all     all     led or a member of   a member of
 *  Workload by assignee        all     all     within those         own only
 *  Workforce section           yes     yes     active members only  no
 *  Suspended count, joiners    yes     yes     no                   no
 *    and leavers
 *  Invoices and payments       yes     yes     yes                  no
 *  Expenses                    all     all     all                  own only
 *
 * - Projects and tasks follow `visibleProjects`, the filter the project list
 *   itself uses. Archived projects are left out, as the list leaves them out.
 * - Invoices and payments follow `finance:view`; expenses follow
 *   `expenses:view_all`, and otherwise are limited to the viewer's own, as
 *   the expense list is.
 * - Suspended and removed members follow `members:view_inactive`.
 * - The workforce section and other people's workload follow
 *   `analytics:view_team`. An employee can read the directory, but the
 *   analytics page does not turn that into organization-wide intelligence
 *   for them: they get a personal view.
 *
 * Being a department's manager or a project's lead changes nothing here
 * beyond what it already changes for the records (a lead sees their project).
 */
export interface AnalyticsAccess {
  /** Whether projects and tasks are the whole organization's, or only those the viewer is on. */
  projects: "all" | "own";
  /** Whether workload is broken down by everyone on the visible projects, or shows the viewer alone. */
  workload: "team" | "self";
  workforce: boolean;
  /** Suspended members, and who joined or was removed. */
  membershipChanges: boolean;
  /** Invoices, payments and balances. */
  invoices: boolean;
  /** Whose expenses are aggregated. */
  expenses: "all" | "own";
}

export function analyticsAccess(role: Role): AnalyticsAccess {
  const team = can(role, "analytics:view_team");
  return {
    projects: seesAllProjects(role) ? "all" : "own",
    workload: team ? "team" : "self",
    workforce: team,
    membershipChanges: team && can(role, "members:view_inactive"),
    invoices: can(role, "finance:view"),
    expenses: can(role, "expenses:view_all") ? "all" : "own",
  };
}

/** The reports that can be exported as CSV, and who may export each. */
export const EXPORT_REPORTS = ["projects", "tasks", "workforce", "finance"] as const;
export type ExportReport = (typeof EXPORT_REPORTS)[number];

export function canExport(role: Role, report: ExportReport): boolean {
  const access = analyticsAccess(role);
  switch (report) {
    case "projects":
    case "tasks":
      // Everyone may export the projects and tasks they can see.
      return true;
    case "workforce":
      return access.workforce;
    case "finance":
      return access.invoices;
  }
}
