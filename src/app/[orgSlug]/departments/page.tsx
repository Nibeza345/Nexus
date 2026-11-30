import type { Metadata } from "next";
import Link from "next/link";

import { NoticeToast } from "@/components/feedback/notice-toast";
import { NativeSelect } from "@/components/forms/native-select";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Notice } from "@/features/auth/components/auth-card";
import { DepartmentForm } from "@/features/departments/components/department-forms";
import { organizationNoticeFor } from "@/features/organizations/notices";
import { EmptyState, oneOf, queryText } from "@/features/projects/components/states";
import { listDepartments, listManagerCandidates } from "@/server/departments/departments";
import { can } from "@/server/rbac/permissions";
import { requireTenant } from "@/server/tenant/require-tenant";

export const metadata: Metadata = { title: "Departments" };

export default async function DepartmentsPage({ params, searchParams }: PageProps<"/[orgSlug]/departments">) {
  const { orgSlug } = await params;
  const context = await requireTenant(orgSlug);
  const query = await searchParams;
  const archived = oneOf(query.show, ["archived"] as const) === "archived";
  const search = queryText(query.q);
  const canManage = can(context.role, "departments:manage");

  const [departments, managers] = await Promise.all([
    listDepartments(context, { archived, search }),
    canManage ? listManagerCandidates(context) : [],
  ]);

  const slug = context.organization.slug;
  const base = `/${slug}/departments`;
  const filtered = Boolean(search || archived);
  const notice = organizationNoticeFor(query.notice);
  const headcount = departments.reduce((sum, department) => sum + department.headcount, 0);

  return (
    <div className="space-y-6">
      {notice ? (
        <>
          <Notice>{notice}</Notice>
          <NoticeToast message={notice} />
        </>
      ) : null}
      <header>
        <h1 className="text-2xl font-semibold tracking-tight">Departments</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          {archived ? "Archived departments." : "How the organization is structured."}{" "}
          {departments.length > 0 && !archived ? (
            <span data-testid="department-summary">
              {departments.length} {departments.length === 1 ? "department" : "departments"}, {headcount} active{" "}
              {headcount === 1 ? "person" : "people"} assigned.
            </span>
          ) : null}
        </p>
      </header>

      {/* Keyed on the current filters: the inputs are uncontrolled, so without a
          key a client-side navigation (such as Clear) would leave them showing,
          and resubmitting, the previous choices. */}
      <form
        key={[search, archived].join("|")}
        method="get"
        action={base}
        className="flex flex-wrap items-end gap-2"
        role="search"
        aria-label="Filter departments"
      >
        <div className="min-w-40 flex-1 space-y-1">
          <label htmlFor="q" className="text-xs text-muted-foreground">
            Search by name
          </label>
          <Input id="q" name="q" type="search" defaultValue={search} placeholder="Search departments" maxLength={100} />
        </div>
        <div className="space-y-1">
          <label htmlFor="show" className="text-xs text-muted-foreground">
            Show
          </label>
          <NativeSelect id="show" name="show" defaultValue={archived ? "archived" : ""} className="w-auto">
            <option value="">Current departments</option>
            <option value="archived">Archived departments</option>
          </NativeSelect>
        </div>
        <Button type="submit" variant="outline">
          Apply
        </Button>
        {filtered ? (
          <Link href={base} className={buttonVariants({ variant: "ghost" })}>
            Clear
          </Link>
        ) : null}
      </form>

      {departments.length === 0 ? (
        filtered ? (
          <EmptyState title="No departments match." testId="no-matching-departments">
            Try a different search, or switch between current and archived departments.
          </EmptyState>
        ) : (
          <EmptyState title="No departments yet." testId="no-departments">
            {canManage
              ? "Create the first one below, then assign people to it from the employee directory."
              : "An owner or admin sets up departments. They will appear here."}
          </EmptyState>
        )
      ) : (
        <ul className="grid gap-3 sm:grid-cols-2" data-testid="department-list">
          {departments.map((department) => (
            <li key={department.id} data-testid="department-card">
              <Link
                href={`${base}/${department.id}`}
                className="flex h-full flex-col gap-2 rounded-xl border bg-card p-4 outline-none hover:bg-muted/50 focus-visible:ring-3 focus-visible:ring-ring/50"
              >
                <p className="flex flex-wrap items-center gap-2 text-sm font-semibold">
                  <span className="break-words">{department.name}</span>
                  {department.archived ? (
                    <Badge variant="outline" className="text-muted-foreground">
                      Archived
                    </Badge>
                  ) : null}
                </p>
                {department.description ? (
                  <p className="line-clamp-2 text-sm text-muted-foreground">{department.description}</p>
                ) : null}
                <p className="mt-auto pt-1 text-xs text-muted-foreground">
                  <span className="font-medium text-foreground tabular" data-testid="department-headcount">
                    {department.headcount}
                  </span>{" "}
                  active {department.headcount === 1 ? "person" : "people"} · Manager:{" "}
                  <span data-testid="department-manager">{department.manager ? department.manager.name : "none"}</span>
                </p>
              </Link>
            </li>
          ))}
        </ul>
      )}

      {canManage ? (
        <section className="rounded-xl border bg-card p-4 sm:p-5" aria-labelledby="new-department-heading">
          <h2 id="new-department-heading" className="mb-4 text-base font-semibold">
            New department
          </h2>
          <DepartmentForm orgSlug={slug} managers={managers} />
        </section>
      ) : (
        <p className="text-sm text-muted-foreground" data-testid="departments-read-only">
          Departments are managed by owners and admins.
        </p>
      )}
    </div>
  );
}
