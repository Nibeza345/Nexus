import "server-only";

import { slugProblem } from "@/features/organizations/slug";
import { auth } from "@/server/auth";
import { db } from "@/server/db/client";
import { departmentExists } from "@/server/departments/departments";
import { employeeVisible } from "@/server/employees/employees";
import { DomainError } from "@/server/errors";
import { clientVisible } from "@/server/finance/clients";
import { expenseVisible } from "@/server/finance/expenses";
import { invoiceVisible } from "@/server/finance/invoices";
import { isUuid, loadProject } from "@/server/projects/access";

import { loadTenantContext, type TenantContext } from "./context";

export type TenantGateDecision = "member" | "signed_out" | "not_found";

/**
 * Decides, before anything is rendered, how a request for an organization
 * address must be answered. Used by the proxy only.
 *
 * Why this exists: with Cache Components the response starts (status 200)
 * before a page's own checks run, so `notFound()` inside a layout or page can
 * show the not-found screen but cannot make the status 404. The status has
 * to be decided here, in front of rendering.
 *
 * It asks the same questions as the pages do, of the same sources:
 *   1. is there a valid session (Better Auth, against the database);
 *   2. is that user an ACTIVE member of a live organization with this slug
 *      (`loadTenantContext`);
 *   3. if the path names a project, or a task in a project, may this member
 *      see it (`loadProject`, the function the project services use).
 * Nothing is cached and nothing from the request is trusted beyond the
 * session cookie it carries. The slug and the ids in the path are lookup
 * keys only: the organization comes from the membership that was found, and
 * a project is looked up inside that organization.
 *
 * "not_found" is the single answer for: no such organization, a deleted one,
 * not a member, suspended, removed, a string that could not be a slug; and,
 * inside an organization the user does belong to, a project or task that
 * does not exist, belongs to another organization, or that this member may
 * not see. The caller cannot tell these apart, and neither can the visitor.
 *
 * This does not replace `requireTenant` or the services' own checks. Pages
 * and Server Actions still verify everything themselves and obtain their own
 * TenantContext; this gate only makes the HTTP status truthful. If it were
 * removed, nothing would become readable: those pages would render the
 * not-found screen with status 200 instead of 404.
 */
export async function tenantGate(
  headers: Headers,
  slug: string,
  rest: readonly string[] = [],
): Promise<TenantGateDecision> {
  const session = await auth().api.getSession({ headers });
  // Signed out comes first, so a visitor without a session learns nothing
  // about which addresses exist: every one of them leads to sign-in.
  if (!session) return "signed_out";

  if (slugProblem(slug) !== null) return "not_found";
  const context = await loadTenantContext(session.user.id, slug);
  if (!context) return "not_found";

  return (await resourceVisible(context, rest)) ? "member" : "not_found";
}

/**
 * Whether the resource named by the rest of the path exists for this member.
 *
 * Paths that name one resource inside the organization are checked:
 *
 *   projects/<projectId>[/...]                  the project must be visible
 *   projects/<projectId>/tasks/<taskId>[/...]   and the task must be in it
 *   departments/<departmentId>[/...]            the department must exist here
 *   employees/<memberId>[/...]                  the member must be visible
 *   finance/clients/<clientId>[/...]            visible to those who may see finance
 *   finance/invoices/<invoiceId>[/...]          likewise (this covers the print view)
 *   finance/expenses/<expenseId>[/...]          one's own, or any for a reviewer
 *
 * Everything else (the organization's own pages, `projects/new`, paths no
 * route matches) passes: there is no further resource to check, and an
 * unmatched path is a 404 from the router anyway.
 */
async function resourceVisible(context: TenantContext, rest: readonly string[]): Promise<boolean> {
  const [section, projectId, subsection, taskId] = rest;
  if (section === "departments" && projectId !== undefined) return departmentExists(context, projectId);
  if (section === "employees" && projectId !== undefined) return employeeVisible(context, projectId);
  if (section === "finance") {
    // rest = ["finance", <kind>, <id>, ...]. "new" and "categories" are pages, not records.
    const [kind, id] = [projectId, subsection];
    if (id === undefined || id === "new" || id === "categories") return true;
    if (kind === "clients") return clientVisible(context, id);
    if (kind === "invoices") return invoiceVisible(context, id);
    if (kind === "expenses") return expenseVisible(context, id);
    return true;
  }
  if (section !== "projects" || projectId === undefined || projectId === "new") return true;

  const organizationId = context.organization.id;
  let visibleProjectId: string;
  try {
    const project = await loadProject(db(), organizationId, { memberId: context.membership.id, role: context.role }, projectId);
    visibleProjectId = project.id;
  } catch (error) {
    // Not found, not in this organization, or not for this member.
    if (error instanceof DomainError && error.kind === "not_found") return false;
    throw error;
  }

  if (subsection !== "tasks" || taskId === undefined) return true;
  if (!isUuid(taskId)) return false;
  const task = await db().task.findFirst({
    where: { organizationId, projectId: visibleProjectId, id: taskId },
    select: { id: true },
  });
  return task !== null;
}
