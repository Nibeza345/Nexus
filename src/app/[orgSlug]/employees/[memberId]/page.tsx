import type { Metadata } from "next";
import Link from "next/link";

import { NoticeToast } from "@/components/feedback/notice-toast";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Notice } from "@/features/auth/components/auth-card";
import { EmployeeProfileForm } from "@/features/departments/components/department-forms";
import { RoleBadge, StatusBadge } from "@/features/organizations/components/badges";
import { organizationNoticeFor } from "@/features/organizations/notices";
import { orNotFound } from "@/features/projects/components/states";
import { listDepartmentOptions } from "@/server/departments/departments";
import { getEmployee } from "@/server/employees/employees";
import { can } from "@/server/rbac/permissions";
import { requireTenant } from "@/server/tenant/require-tenant";

export const metadata: Metadata = { title: "Employee" };

const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part.charAt(0).toUpperCase())
    .join("") || "?";

const dateFormat = new Intl.DateTimeFormat("en-GB", { dateStyle: "long", timeZone: "UTC" });
const linkClass = "text-primary underline-offset-4 hover:underline";

export default async function EmployeePage({ params, searchParams }: PageProps<"/[orgSlug]/employees/[memberId]">) {
  const { orgSlug, memberId } = await params;
  const context = await requireTenant(orgSlug);
  // Not found covers: no such member, a member of another organization, and
  // one this viewer may not see.
  const employee = await orNotFound(getEmployee(context, memberId));
  const query = await searchParams;
  const notice = organizationNoticeFor(query.notice);

  const slug = context.organization.slug;
  const departments = employee.canEditProfile ? await listDepartmentOptions(context) : [];
  // Someone already in an archived department keeps it as their current
  // value, so saving their title does not silently move them.
  const options =
    employee.department && !departments.some((option) => option.id === employee.department!.id)
      ? [{ id: employee.department.id, name: `${employee.department.name} (archived)` }, ...departments]
      : departments;

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      {notice ? (
        <>
          <Notice>{notice}</Notice>
          <NoticeToast message={notice} />
        </>
      ) : null}

      <header className="space-y-3">
        <Link href={`/${slug}/employees`} className={`text-sm ${linkClass}`}>
          ← Employees
        </Link>
        <div className="flex flex-wrap items-center gap-4">
          <Avatar className="size-12 text-base">
            <AvatarFallback>{initials(employee.name)}</AvatarFallback>
          </Avatar>
          <div className="min-w-0">
            <h1 className="flex flex-wrap items-center gap-2 text-2xl font-semibold tracking-tight">
              <span className="break-words">{employee.name}</span>
              {employee.isSelf ? <Badge variant="secondary">You</Badge> : null}
            </h1>
            <p className="truncate text-sm text-muted-foreground">{employee.email}</p>
          </div>
        </div>
      </header>

      <section aria-labelledby="profile-heading">
        <h2 id="profile-heading" className="sr-only">
          Work profile
        </h2>
        <dl className="divide-y rounded-xl border bg-card text-sm" data-testid="employee-profile">
          <Row label="Role">
            <RoleBadge role={employee.role} />
          </Row>
          <Row label="Status">
            {employee.status === "ACTIVE" ? "Active" : <StatusBadge status={employee.status} />}
          </Row>
          <Row label="Job title">
            <span data-testid="detail-job-title">{employee.jobTitle ?? <span className="text-muted-foreground">Not set</span>}</span>
          </Row>
          <Row label="Department">
            <span data-testid="detail-department">
              {employee.department ? (
                <Link href={`/${slug}/departments/${employee.department.id}`} className={linkClass}>
                  {employee.department.name}
                  {employee.department.archived ? " (archived)" : ""}
                </Link>
              ) : (
                <span className="text-muted-foreground">None</span>
              )}
            </span>
          </Row>
          <Row label="Manages">
            <span data-testid="detail-manages">
              {employee.manages.length === 0 ? (
                <span className="text-muted-foreground">No department</span>
              ) : (
                employee.manages.map((department, index) => (
                  <span key={department.id}>
                    {index > 0 ? ", " : ""}
                    <Link href={`/${slug}/departments/${department.id}`} className={linkClass}>
                      {department.name}
                    </Link>
                  </span>
                ))
              )}
            </span>
          </Row>
          <Row label="Joined">{dateFormat.format(employee.joinedAt)}</Row>
        </dl>
      </section>

      {employee.canEditProfile ? (
        <section className="rounded-xl border bg-card p-4 sm:p-5" aria-labelledby="edit-heading">
          <h2 id="edit-heading" className="mb-4 text-base font-semibold">
            Edit work profile
          </h2>
          <EmployeeProfileForm
            orgSlug={slug}
            memberId={employee.memberId}
            jobTitle={employee.jobTitle}
            departmentId={employee.department?.id ?? null}
            departments={options}
          />
          {can(context.role, "members:manage") ? (
            <p className="mt-4 border-t pt-4 text-sm text-muted-foreground">
              Role, suspension and removal are managed on the{" "}
              <Link href={`/${slug}/members`} className={linkClass}>
                Members page
              </Link>
              .
            </p>
          ) : null}
        </section>
      ) : (
        <p className="text-sm text-muted-foreground" data-testid="profile-read-only">
          {employee.status === "REMOVED"
            ? "This person has been removed from the organization. Their work profile was cleared."
            : "Work profiles are maintained by owners and admins."}
        </p>
      )}
    </div>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex min-h-11 flex-wrap items-center justify-between gap-x-4 gap-y-1 px-4 py-2">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 text-right">{children}</dd>
    </div>
  );
}
