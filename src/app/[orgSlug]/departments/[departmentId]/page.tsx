import type { Metadata } from "next";
import Link from "next/link";

import { NoticeToast } from "@/components/feedback/notice-toast";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Notice } from "@/features/auth/components/auth-card";
import { DepartmentForm, DepartmentLifecycle } from "@/features/departments/components/department-forms";
import { RoleBadge, StatusBadge } from "@/features/organizations/components/badges";
import { organizationNoticeFor } from "@/features/organizations/notices";
import { EmptyState, orNotFound } from "@/features/projects/components/states";
import { getDepartment, listManagerCandidates } from "@/server/departments/departments";
import { requireTenant } from "@/server/tenant/require-tenant";

export const metadata: Metadata = { title: "Department" };

const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part.charAt(0).toUpperCase())
    .join("") || "?";

const dateFormat = new Intl.DateTimeFormat("en-GB", { dateStyle: "long", timeZone: "UTC" });
const linkClass = "text-primary underline-offset-4 hover:underline";

export default async function DepartmentPage({ params, searchParams }: PageProps<"/[orgSlug]/departments/[departmentId]">) {
  const { orgSlug, departmentId } = await params;
  const context = await requireTenant(orgSlug);
  // Not found covers a department that does not exist and one in another organization.
  const department = await orNotFound(getDepartment(context, departmentId));
  const query = await searchParams;
  const notice = organizationNoticeFor(query.notice);

  const slug = context.organization.slug;
  const managers = department.canManage && !department.archived ? await listManagerCandidates(context) : [];

  return (
    <div className="space-y-8">
      {notice ? (
        <>
          <Notice>{notice}</Notice>
          <NoticeToast message={notice} />
        </>
      ) : null}

      <header className="space-y-3">
        <Link href={`/${slug}/departments`} className={`text-sm ${linkClass}`}>
          ← Departments
        </Link>
        <h1 className="flex flex-wrap items-center gap-2 text-2xl font-semibold tracking-tight">
          <span className="break-words">{department.name}</span>
          {department.archived ? (
            <Badge variant="outline" className="text-muted-foreground" data-testid="department-archived-badge">
              Archived
            </Badge>
          ) : null}
        </h1>
        {department.description ? (
          <p className="max-w-3xl text-sm whitespace-pre-wrap text-muted-foreground" data-testid="department-description">
            {department.description}
          </p>
        ) : null}
        {department.archived ? (
          <Notice tone="warning">
            This department is archived. It takes no members and no manager until an owner or admin restores it.
          </Notice>
        ) : null}
      </header>

      {/* Counted from the membership table on each request. */}
      <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-xl border bg-border sm:grid-cols-3">
        <div className="bg-card p-4">
          <dt className="text-xs text-muted-foreground">Active employees</dt>
          <dd className="tabular mt-1 text-2xl font-semibold" data-testid="detail-headcount">
            {department.headcount}
          </dd>
        </div>
        <div className="bg-card p-4">
          <dt className="text-xs text-muted-foreground">Manager</dt>
          <dd className="mt-1 truncate text-sm font-medium" data-testid="detail-manager">
            {department.manager ? (
              <Link href={`/${slug}/employees/${department.manager.memberId}`} className={linkClass}>
                {department.manager.name}
              </Link>
            ) : (
              <span className="text-muted-foreground">None</span>
            )}
          </dd>
        </div>
        <div className="col-span-2 bg-card p-4 sm:col-span-1">
          <dt className="text-xs text-muted-foreground">Created</dt>
          <dd className="mt-1 text-sm font-medium">{dateFormat.format(department.createdAt)}</dd>
        </div>
      </dl>

      <section aria-labelledby="people-heading" className="space-y-3">
        <h2 id="people-heading" className="text-base font-semibold">
          People in this department
        </h2>
        {department.members.length === 0 ? (
          <EmptyState title="Nobody is assigned to this department." testId="department-empty">
            {department.canManage && !department.archived
              ? "Assign people from the employee directory: open an employee and choose this department."
              : undefined}
          </EmptyState>
        ) : (
          <ul className="divide-y rounded-xl border bg-card" data-testid="department-member-list">
            {department.members.map((member) => (
              <li key={member.memberId} data-testid="department-member-row">
                <Link
                  href={`/${slug}/employees/${member.memberId}`}
                  className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 outline-none hover:bg-muted/50 focus-visible:ring-3 focus-visible:ring-ring/50"
                >
                  <Avatar>
                    <AvatarFallback>{initials(member.name)}</AvatarFallback>
                  </Avatar>
                  <div className="min-w-0 flex-1">
                    <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
                      <span className="truncate">{member.name}</span>
                      {member.isManager ? <Badge variant="secondary">Manager</Badge> : null}
                      <RoleBadge role={member.role} />
                      <StatusBadge status={member.status} />
                    </p>
                    <p className="truncate text-xs text-muted-foreground">{member.email}</p>
                  </div>
                  <p className="text-sm">{member.jobTitle ?? <span className="text-muted-foreground">No job title</span>}</p>
                </Link>
              </li>
            ))}
          </ul>
        )}
        {department.membersTruncated ? (
          <p className="text-sm text-muted-foreground">
            Showing the first {department.members.length}.{" "}
            <Link href={`/${slug}/employees?department=${department.id}`} className={linkClass}>
              See everyone in the directory
            </Link>
            .
          </p>
        ) : null}
      </section>

      {department.canManage ? (
        <>
          {department.archived ? null : (
            <section className="rounded-xl border bg-card p-4 sm:p-5" aria-labelledby="edit-department-heading">
              <h2 id="edit-department-heading" className="mb-4 text-base font-semibold">
                Edit department
              </h2>
              <DepartmentForm
                orgSlug={slug}
                managers={managers}
                department={{
                  id: department.id,
                  name: department.name,
                  description: department.description,
                  managerMemberId: department.manager?.memberId ?? null,
                }}
              />
            </section>
          )}
          <section className="rounded-xl border bg-card p-4 sm:p-5" aria-labelledby="lifecycle-heading">
            <h2 id="lifecycle-heading" className="mb-3 text-base font-semibold">
              Archive or delete
            </h2>
            <DepartmentLifecycle
              orgSlug={slug}
              departmentId={department.id}
              archived={department.archived}
              assignedCount={department.assignedCount}
            />
          </section>
        </>
      ) : (
        <p className="text-sm text-muted-foreground" data-testid="department-read-only">
          Departments are managed by owners and admins.
        </p>
      )}
    </div>
  );
}
