import type { Metadata } from "next";
import Link from "next/link";

import { NativeSelect } from "@/components/forms/native-select";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { RoleBadge, StatusBadge } from "@/features/organizations/components/badges";
import { EmptyState, oneOf, queryText } from "@/features/projects/components/states";
import { listDepartmentOptions } from "@/server/departments/departments";
import { EMPLOYEE_SORTS, listEmployees, SORT_DIRECTIONS } from "@/server/employees/employees";
import { can } from "@/server/rbac/permissions";
import { MEMBER_STATUSES, ROLES, roleLabels } from "@/server/rbac/roles";
import { requireTenant } from "@/server/tenant/require-tenant";

export const metadata: Metadata = { title: "Employees" };

const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part.charAt(0).toUpperCase())
    .join("") || "?";

const dateFormat = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeZone: "UTC" });
const statusLabels = { ACTIVE: "Active", SUSPENDED: "Suspended", REMOVED: "Removed" } as const;
const sortLabels: Record<string, string> = {
  "name:asc": "Name, A to Z",
  "name:desc": "Name, Z to A",
  "joined:desc": "Newest first",
  "joined:asc": "Longest serving first",
};

export default async function EmployeesPage({ params, searchParams }: PageProps<"/[orgSlug]/employees">) {
  const { orgSlug } = await params;
  const context = await requireTenant(orgSlug);
  const query = await searchParams;

  // Every value from the URL is checked against a closed list or bounded
  // before it is used. Unknown values are ignored.
  const search = queryText(query.q);
  const role = oneOf(query.role, ROLES);
  const status = oneOf(query.status, MEMBER_STATUSES);
  const department = queryText(query.department) || undefined;
  const [sortKey, directionKey] = queryText(query.sort).split(":");
  const sort = oneOf(sortKey, EMPLOYEE_SORTS) ?? "name";
  const direction = oneOf(directionKey, SORT_DIRECTIONS) ?? "asc";
  const requestedPage = Number.parseInt(queryText(query.page), 10);

  const [directory, departments] = await Promise.all([
    listEmployees(context, { search, role, status, department, sort, direction, page: Number.isNaN(requestedPage) ? 1 : requestedPage }),
    listDepartmentOptions(context),
  ]);

  const slug = context.organization.slug;
  const base = `/${slug}/employees`;
  const filtered = Boolean(search || role || status || department);
  const canEdit = can(context.role, "employees:edit_profile");
  const first = (directory.page - 1) * directory.pageSize + 1;
  const last = first + directory.items.length - 1;

  /** The current filters as a query string, with one value replaced. */
  const withPage = (page: number) => {
    const next = new URLSearchParams();
    if (search) next.set("q", search);
    if (role) next.set("role", role);
    if (status) next.set("status", status);
    if (department) next.set("department", department);
    if (sort !== "name" || direction !== "asc") next.set("sort", `${sort}:${direction}`);
    if (page > 1) next.set("page", String(page));
    const text = next.toString();
    return text ? `${base}?${text}` : base;
  };

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Employees</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Everyone in {context.organization.name}, with their role, job title and department.
          </p>
        </div>
        {can(context.role, "members:manage") ? (
          <Link href={`/${slug}/members`} className={buttonVariants({ variant: "outline" })}>
            Manage membership
          </Link>
        ) : null}
      </header>

      {/* A plain GET form: filters live in the URL and work without JavaScript. */}
      {/* Keyed on the current filters: the inputs are uncontrolled, so without a
          key a client-side navigation (such as Clear) would leave them showing,
          and resubmitting, the previous choices. */}
      <form
        key={[search, department, role, status, sort, direction].join("|")}
        method="get"
        action={base}
        className="flex flex-wrap items-end gap-2"
        role="search"
        aria-label="Filter employees"
      >
        <div className="min-w-44 flex-1 space-y-1">
          <label htmlFor="q" className="text-xs text-muted-foreground">
            Search by name or email
          </label>
          <Input id="q" name="q" type="search" defaultValue={search} placeholder="Search employees" maxLength={100} />
        </div>
        <div className="space-y-1">
          <label htmlFor="department" className="text-xs text-muted-foreground">
            Department
          </label>
          <NativeSelect id="department" name="department" defaultValue={department ?? ""} className="w-auto max-w-44">
            <option value="">Any department</option>
            <option value="none">No department</option>
            {departments.map((option) => (
              <option key={option.id} value={option.id}>
                {option.name}
              </option>
            ))}
          </NativeSelect>
        </div>
        <div className="space-y-1">
          <label htmlFor="role" className="text-xs text-muted-foreground">
            Role
          </label>
          <NativeSelect id="role" name="role" defaultValue={role ?? ""} className="w-auto">
            <option value="">Any role</option>
            {ROLES.map((value) => (
              <option key={value} value={value}>
                {roleLabels[value]}
              </option>
            ))}
          </NativeSelect>
        </div>
        {/* Only those who manage membership can see anyone who is not active. */}
        {directory.includesInactive ? (
          <div className="space-y-1">
            <label htmlFor="status" className="text-xs text-muted-foreground">
              Status
            </label>
            <NativeSelect id="status" name="status" defaultValue={status ?? ""} className="w-auto">
              <option value="">Active and suspended</option>
              {MEMBER_STATUSES.map((value) => (
                <option key={value} value={value}>
                  {statusLabels[value]}
                </option>
              ))}
            </NativeSelect>
          </div>
        ) : null}
        <div className="space-y-1">
          <label htmlFor="sort" className="text-xs text-muted-foreground">
            Sort
          </label>
          <NativeSelect id="sort" name="sort" defaultValue={`${sort}:${direction}`} className="w-auto">
            {Object.entries(sortLabels).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </NativeSelect>
        </div>
        <Button type="submit" variant="outline">
          Apply
        </Button>
        {filtered || sort !== "name" || direction !== "asc" ? (
          <Link href={base} className={buttonVariants({ variant: "ghost" })}>
            Clear
          </Link>
        ) : null}
      </form>

      {directory.items.length === 0 ? (
        <EmptyState title="No employees match these filters." testId="no-matching-employees">
          Try a different search, or clear the filters.
        </EmptyState>
      ) : (
        <>
          <p className="text-sm text-muted-foreground" data-testid="employee-count" aria-live="polite">
            Showing {first}–{last} of {directory.total}
          </p>
          <ul className="divide-y rounded-xl border bg-card" data-testid="employee-list">
            {directory.items.map((employee) => (
              <li key={employee.memberId} data-testid="employee-row">
                <Link
                  href={`${base}/${employee.memberId}`}
                  className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 outline-none hover:bg-muted/50 focus-visible:ring-3 focus-visible:ring-ring/50"
                >
                  <Avatar>
                    <AvatarFallback>{initials(employee.name)}</AvatarFallback>
                  </Avatar>
                  <div className="min-w-0 flex-1 basis-48">
                    <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
                      <span className="truncate">{employee.name}</span>
                      {employee.isSelf ? <Badge variant="secondary">You</Badge> : null}
                      <RoleBadge role={employee.role} />
                      <StatusBadge status={employee.status} />
                    </p>
                    <p className="truncate text-xs text-muted-foreground">{employee.email}</p>
                  </div>
                  <div className="min-w-0 basis-40 text-sm">
                    <p className="truncate" data-testid="employee-job-title">
                      {employee.jobTitle ?? <span className="text-muted-foreground">No job title</span>}
                    </p>
                    <p className="truncate text-xs text-muted-foreground" data-testid="employee-department">
                      {employee.department ? employee.department.name : "No department"}
                    </p>
                  </div>
                  <p className="text-xs text-muted-foreground tabular">Joined {dateFormat.format(employee.joinedAt)}</p>
                </Link>
              </li>
            ))}
          </ul>

          {directory.pageCount > 1 ? (
            <nav aria-label="Pages" className="flex items-center justify-between gap-3" data-testid="employee-pagination">
              {directory.page > 1 ? (
                <Link href={withPage(directory.page - 1)} className={buttonVariants({ variant: "outline" })} rel="prev">
                  Previous
                </Link>
              ) : (
                <span />
              )}
              <p className="text-sm text-muted-foreground">
                Page {directory.page} of {directory.pageCount}
              </p>
              {directory.page < directory.pageCount ? (
                <Link href={withPage(directory.page + 1)} className={buttonVariants({ variant: "outline" })} rel="next">
                  Next
                </Link>
              ) : (
                <span />
              )}
            </nav>
          ) : null}
        </>
      )}

      {canEdit ? null : (
        <p className="text-sm text-muted-foreground" data-testid="directory-read-only">
          The directory is read-only for your role. Owners and admins maintain job titles and departments.
        </p>
      )}
    </div>
  );
}
