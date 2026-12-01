import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { analyticsAccess } from "@/server/analytics/access";
import { exportFinance, getFinanceAnalytics } from "@/server/analytics/finance";
import { addDays, resolveRange, startOfDay, type ReportRange } from "@/server/analytics/range";
import {
  exportProjects,
  exportTaskReport,
  getProjectAnalytics,
  getTaskAnalytics,
  listTaskReport,
  PROJECT_EXPORT_COLUMNS,
  TASK_EXPORT_COLUMNS,
} from "@/server/analytics/work";
import { exportWorkforce, getWorkforceAnalytics } from "@/server/analytics/workforce";
import { db } from "@/server/db/client";
import { createDepartment, setDepartmentArchived } from "@/server/departments/departments";
import { createClient } from "@/server/finance/clients";
import { createCategory } from "@/server/finance/expenses";
import { createInvoice, issueInvoice, listInvoices, recordPayment, reversePayment, voidInvoice } from "@/server/finance/invoices";
import { getFinancialOverview } from "@/server/finance/overview";
import { todayUtc } from "@/server/finance/shared";
import { addProjectMember, createProject, listProjects, setProjectArchived } from "@/server/projects/projects";
import { createTask } from "@/server/projects/tasks";
import type { ProjectStatus, TaskPriority, TaskStatus } from "@/server/rbac/projects";
import { ROLES } from "@/server/rbac/roles";
import type { TenantContext } from "@/server/tenant/context";

import { addMember, contextFor, expectDomainError, seedOrganization, type SeededOrganization } from "./support/tenancy";

/**
 * Analytics against a real database: every figure checked against records
 * created for the purpose, for each role, with another organization's data
 * present throughout.
 *
 * Dates are positioned relative to today (UTC), and set explicitly on every
 * record, so the expectations hold on any day the suite runs.
 */

const TODAY = todayUtc();
/** The day `n` days before today. */
const ago = (n: number) => addDays(TODAY, -n);
const at = (day: string, time = "12:00:00.000") => new Date(`${day}T${time}Z`);
const range = (query: Record<string, string> = {}): ReportRange => resolveRange(query, TODAY);
const LAST_30 = range();

afterAll(async () => {
  await db().$disconnect();
});

async function collect(rows: AsyncGenerator<string>): Promise<string> {
  let text = "";
  for await (const chunk of rows) text += chunk;
  return text;
}
const lines = (csv: string) => csv.trimEnd().split("\r\n");

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

async function project(
  context: TenantContext,
  name: string,
  options: { status?: ProjectStatus; lead?: string; due?: string | null; created: string },
): Promise<string> {
  const { id } = await createProject(context, {
    name,
    description: null,
    status: options.status ?? "ACTIVE",
    startDate: ago(400),
    dueDate: options.due ?? null,
    leadMemberId: options.lead ?? context.membership.id,
  });
  await db().project.update({ where: { id }, data: { createdAt: at(options.created) } });
  return id;
}

async function task(
  context: TenantContext,
  projectId: string,
  title: string,
  options: { status?: TaskStatus; priority?: TaskPriority; assignee?: string; due?: string; created: Date; completed?: Date },
): Promise<string> {
  const { id } = await createTask(context, projectId, {
    title,
    description: null,
    priority: options.priority ?? "MEDIUM",
    dueDate: options.due ?? null,
    assigneeMemberId: options.assignee ?? null,
  });
  await db().task.update({
    where: { id },
    data: { status: options.status ?? "TODO", createdAt: options.created, completedAt: options.completed ?? null },
  });
  return id;
}

const FORMULA_TITLE = '=HYPERLINK("http://evil.test","Click me")';
const FORMULA_PROJECT = "+SUM(1,1), with a comma";

/**
 * Four live projects and one archived, with ten tasks placed on and around
 * the period boundaries. See the expectations for what each is there to prove.
 */
async function seedWork(org: SeededOrganization) {
  const { OWNER, ADMIN, MANAGER } = org.contexts;
  const { manager, employee } = org.members;

  const alpha = await project(OWNER, "Alpha", { due: ago(14), created: ago(5) });
  await addProjectMember(OWNER, alpha, manager.memberId);
  await addProjectMember(OWNER, alpha, employee.memberId);
  const beta = await project(MANAGER, "Beta", { status: "PLANNED", due: addDays(TODAY, 200), created: ago(40) });
  const gamma = await project(ADMIN, "Gamma", { status: "COMPLETED", created: ago(300) });
  const hold = await project(OWNER, FORMULA_PROJECT, { status: "ON_HOLD", created: ago(3) });
  const archived = await project(OWNER, "Archived project", { due: ago(100), created: ago(4) });

  const tasks = {
    // Open and overdue, assigned to the employee, created in the period.
    t1: await task(OWNER, alpha, FORMULA_TITLE, { priority: "HIGH", assignee: employee.memberId, due: ago(5), created: at(ago(4)) }),
    // Due today: open, not overdue.
    t2: await task(OWNER, alpha, "Due today", { status: "IN_PROGRESS", priority: "URGENT", assignee: manager.memberId, due: TODAY, created: at(ago(14)) }),
    // Completed in the last millisecond of yesterday.
    t3: await task(OWNER, alpha, "Done yesterday", { status: "DONE", assignee: employee.memberId, created: at(ago(40)), completed: at(ago(1), "23:59:59.999") }),
    // Completed in the previous period.
    t4: await task(OWNER, alpha, "Done last period", { status: "DONE", created: at(ago(40)), completed: at(ago(35)) }),
    // Cancelled: never completed work, never overdue, out of the completion rate.
    t5: await task(OWNER, alpha, "Cancelled", { status: "CANCELLED", due: ago(70), created: at(ago(10)) }),
    // Created in the first instant of the period.
    t6: await task(OWNER, alpha, "First instant", { status: "IN_REVIEW", priority: "LOW", created: at(ago(29), "00:00:00.000") }),
    // Created in the last instant of the previous period.
    t7: await task(MANAGER, beta, "Last instant before", { assignee: manager.memberId, due: ago(40), created: at(ago(30), "23:59:59.999") }),
    // Completed in the first instant of tomorrow: done, but not "completed in the period".
    t8: await task(MANAGER, beta, "Done tomorrow", { status: "DONE", created: at(ago(65)), completed: at(addDays(TODAY, 1), "00:00:00.000") }),
    t9: await task(ADMIN, gamma, "Long ago", { status: "DONE", created: at(ago(299)), completed: at(ago(250)) }),
    // In an archived project: counted nowhere.
    t10: await task(OWNER, archived, "In an archived project", { due: ago(90), created: at(ago(2)) }),
  };
  await setProjectArchived(OWNER, archived, true);
  return { alpha, beta, gamma, hold, archived, tasks };
}

async function seedWorkforce(org: SeededOrganization) {
  const { OWNER } = org.contexts;
  const { owner, admin, manager, employee, suspended, removed } = org.members;
  const engineering = await createDepartment(OWNER, { name: "Engineering", description: null, managerMemberId: null });
  const design = await createDepartment(OWNER, { name: "Design", description: null, managerMemberId: null });
  const old = await createDepartment(OWNER, { name: "Closed department", description: null, managerMemberId: null });
  await setDepartmentArchived(OWNER, old.id, true);

  const set = (memberId: string, data: { departmentId?: string; joinedAt: Date; removedAt?: Date }) => db().organizationMember.update({ where: { id: memberId }, data });
  await set(owner.memberId, { joinedAt: at(ago(500)) });
  await set(admin.memberId, { departmentId: design.id, joinedAt: at(ago(10)) });
  await set(manager.memberId, { departmentId: engineering.id, joinedAt: at(ago(45)) });
  await set(employee.memberId, { departmentId: engineering.id, joinedAt: at(ago(0), "00:00:00.000") });
  await set(suspended.memberId, { joinedAt: at(ago(12)) });
  await set(removed.memberId, { joinedAt: at(ago(50)), removedAt: at(ago(5)) });
  return { engineering: engineering.id, design: design.id };
}

async function invoice(context: TenantContext, clientId: string, issued: string, due: string, unitPrice: string) {
  const { id } = await createInvoice(context, {
    clientId,
    issueDate: issued,
    dueDate: due,
    discount: null,
    taxRate: null,
    notes: null,
    items: [{ description: "Work", quantity: "1", unitPrice }],
  });
  return id;
}

const pay = (context: TenantContext, invoiceId: string, amount: string, paidOn: string) =>
  recordPayment(context, invoiceId, { amount, paidOn, method: "CASH", reference: null, notes: null });

async function seedFinance(org: SeededOrganization) {
  const { OWNER } = org.contexts;
  const { owner, admin, manager, employee } = org.members;
  const organizationId = org.id;
  const client = await createClient(OWNER, { name: "Client", companyName: null, email: null, phone: null, billingAddress: null, notes: null });

  // USD. Issued in the period, part paid, one payment reversed, past due.
  const partPaid = await invoice(OWNER, client.id, ago(10), ago(2), "1000");
  await issueInvoice(OWNER, partPaid);
  await pay(OWNER, partPaid, "400", ago(5));
  const mistaken = await pay(OWNER, partPaid, "100", ago(3));
  await reversePayment(OWNER, partPaid, mistaken.id, "Entered twice");
  // Issued and paid in full, both in the previous period.
  const earlier = await invoice(OWNER, client.id, ago(40), ago(30), "500");
  await issueInvoice(OWNER, earlier);
  await pay(OWNER, earlier, "500", ago(35));
  // A draft: never invoiced.
  await invoice(OWNER, client.id, ago(1), addDays(TODAY, 30), "9999");
  // Issued, then voided: not invoiced.
  const withdrawn = await invoice(OWNER, client.id, ago(8), addDays(TODAY, 30), "250");
  await issueInvoice(OWNER, withdrawn);
  await voidInvoice(OWNER, withdrawn, "Wrong client");
  // Issued today, unpaid, not yet due.
  const fresh = await invoice(OWNER, client.id, TODAY, addDays(TODAY, 30), "300");
  await issueInvoice(OWNER, fresh);

  const { id: categoryId } = await createCategory(OWNER, "General");
  const expense = (data: {
    title: string;
    amount: string;
    by: string;
    status: "DRAFT" | "SUBMITTED" | "APPROVED" | "REJECTED" | "PAID";
    submitted?: string;
    reviewed?: string;
    reviewer?: string;
    paid?: string;
    currency?: string;
  }) =>
    db().expense.create({
      data: {
        organizationId,
        title: data.title,
        amount: data.amount,
        currency: data.currency ?? "USD",
        categoryId,
        expenseDate: startOfDay(ago(60)),
        status: data.status,
        submittedByMemberId: data.by,
        submittedAt: data.submitted ? at(data.submitted) : null,
        reviewerMemberId: data.reviewer ?? null,
        reviewedAt: data.reviewed ? at(data.reviewed) : null,
        rejectionReason: data.status === "REJECTED" ? "No receipt" : null,
        paidAt: data.paid ? at(data.paid) : null,
        paidByMemberId: data.paid ? owner.memberId : null,
      },
    });
  await expense({ title: "Awaiting", amount: "100", by: employee.memberId, status: "SUBMITTED", submitted: ago(3) });
  await expense({ title: "Approved", amount: "50", by: employee.memberId, status: "APPROVED", submitted: ago(6), reviewed: ago(4), reviewer: manager.memberId });
  // Submitted and approved in the previous period, paid in this one.
  await expense({ title: "Paid", amount: "70", by: manager.memberId, status: "PAID", submitted: ago(45), reviewed: ago(40), reviewer: owner.memberId, paid: ago(2) });
  await expense({ title: "Rejected", amount: "30", by: employee.memberId, status: "REJECTED", submitted: ago(5), reviewed: ago(4), reviewer: manager.memberId });
  await expense({ title: "Draft", amount: "999", by: employee.memberId, status: "DRAFT" });

  // A second currency, with no decimals. Everything about it is in the previous period except the invoice.
  await db().organization.update({ where: { id: organizationId }, data: { currency: "RWF" } });
  const francs = await invoice(OWNER, client.id, ago(2), addDays(TODAY, 10), "5000");
  await issueInvoice(OWNER, francs);
  await pay(OWNER, francs, "5000", ago(1));
  await expense({ title: "Francs", amount: "2000", by: owner.memberId, status: "PAID", submitted: ago(35), reviewed: ago(33), reviewer: admin.memberId, paid: ago(31), currency: "RWF" });
}

let org: SeededOrganization;
let other: SeededOrganization;
let departments: Awaited<ReturnType<typeof seedWorkforce>>;

beforeAll(async () => {
  // Another organization with a full set of its own records exists before anything is measured.
  other = await seedOrganization();
  await seedWork(other);
  await seedWorkforce(other);
  await seedFinance(other);

  org = await seedOrganization();
  await seedWork(org);
  departments = await seedWorkforce(org);
  await seedFinance(org);
}, 120_000);

// ---------------------------------------------------------------------------
// Projects
// ---------------------------------------------------------------------------

describe("project analytics", () => {
  it("an owner and an admin see every live project, with each figure as defined", async () => {
    for (const role of ["OWNER", "ADMIN"] as const) {
      const report = await getProjectAnalytics(org.contexts[role], LAST_30, { detail: true });
      expect(report.scope).toBe("all");
      expect(report.total).toBe(4); // the archived one is left out
      expect(Object.fromEntries(report.byStatus.map((row) => [row.status, row.count]))).toEqual({ PLANNED: 1, ACTIVE: 1, ON_HOLD: 1, COMPLETED: 1 });
      expect(report).toMatchObject({ active: 1, completed: 1, overdue: 1 }); // Alpha is past due; Gamma is completed; the on-hold one has no due date
      // Created: Alpha and the on-hold project in the period; Beta in the one before.
      expect(report.created).toEqual({ current: 2, previous: 1, comparison: { change: "up", percent: "100.0" } });
      expect(Object.fromEntries(report.progressBands!.map((row) => [row.band, row.count]))).toEqual({ none: 1, "0": 0, "1-49": 1, "50-99": 1, "100": 1 });
      // Most projects first; equal counts in name order.
      expect(report.byLead!.map((row) => [row.name, row.count])).toEqual([
        ["Owner", 2],
        ...[org.members.admin.name, org.members.manager.name].sort((a, b) => a.localeCompare(b)).map((name) => [name, 1]),
      ]);
    }
  });

  it("progress is done over not-cancelled, and a project without tasks has none", async () => {
    const report = await getProjectAnalytics(org.contexts.OWNER, LAST_30, { detail: true });
    const byName = Object.fromEntries(report.progress!.map((row) => [row.name, row]));
    // Completed projects are not "in flight".
    expect(Object.keys(byName).sort()).toEqual(["Alpha", "Beta", FORMULA_PROJECT].sort());
    expect(byName.Alpha).toMatchObject({ tasks: 5, done: 2, percent: "40.0", overdue: true, status: "ACTIVE" });
    expect(byName.Beta).toMatchObject({ tasks: 2, done: 1, percent: "50.0", overdue: false });
    expect(byName[FORMULA_PROJECT]).toMatchObject({ tasks: 0, done: 0, percent: null, overdue: false });
    // Earliest due date first.
    expect(report.progress![0]!.name).toBe("Alpha");
  });

  it("the series has one point per day, zeros included, and puts each project on its creation day", async () => {
    const report = await getProjectAnalytics(org.contexts.OWNER, LAST_30, { detail: true });
    const series = report.createdSeries!;
    expect(series.unit).toBe("day");
    expect(series.points).toHaveLength(30);
    expect(series.points[0]!.bucket).toBe(ago(29));
    expect(series.points.at(-1)!.bucket).toBe(TODAY);
    const created = Object.fromEntries(series.points.filter((point) => point.values.created! > 0).map((point) => [point.bucket, point.values.created]));
    expect(created).toEqual({ [ago(5)]: 1, [ago(3)]: 1 });
    expect(series.points.reduce((sum, point) => sum + point.values.created!, 0)).toBe(report.created.current);
  });

  it("a manager sees the projects they lead or belong to; an employee the ones they are on", async () => {
    const manager = await getProjectAnalytics(org.contexts.MANAGER, LAST_30, { detail: true });
    expect(manager).toMatchObject({ scope: "own", total: 2, active: 1, completed: 0, overdue: 1 });
    expect(manager.created).toMatchObject({ current: 1, previous: 1, comparison: { change: "same" } });
    expect(manager.byLead!.map((row) => row.count)).toEqual([1, 1]);

    const employee = await getProjectAnalytics(org.contexts.EMPLOYEE, LAST_30, { detail: true });
    expect(employee).toMatchObject({ scope: "own", total: 1, active: 1, completed: 0, overdue: 1 });
    expect(employee.progress!.map((row) => row.name)).toEqual(["Alpha"]);
    // No breakdown by person for an employee.
    expect(employee.byLead).toBeNull();
    expect(Object.fromEntries(employee.progressBands!.map((row) => [row.band, row.count]))).toEqual({ none: 0, "0": 0, "1-49": 1, "50-99": 0, "100": 0 });
  });

  it.each(ROLES)("for %s the total is exactly the number of projects their project list shows", async (role) => {
    const context = org.contexts[role];
    const [report, listed] = await Promise.all([getProjectAnalytics(context, LAST_30), listProjects(context)]);
    expect(report.total).toBe(listed.length);
    for (const status of ["PLANNED", "ACTIVE", "ON_HOLD", "COMPLETED"] as const) {
      expect(report.byStatus.find((row) => row.status === status)!.count, status).toBe((await listProjects(context, { status })).length);
    }
  });
});

// ---------------------------------------------------------------------------
// Tasks
// ---------------------------------------------------------------------------

describe("task analytics", () => {
  it("an owner's figures: statuses, open, overdue, rates, and both flows with their comparison", async () => {
    const report = await getTaskAnalytics(org.contexts.OWNER, LAST_30, { detail: true });
    expect(report.scope).toBe("all");
    expect(report.total).toBe(9);
    expect(Object.fromEntries(report.byStatus.map((row) => [row.status, row.count]))).toEqual({ TODO: 2, IN_PROGRESS: 1, IN_REVIEW: 1, DONE: 4, CANCELLED: 1 });
    expect(report).toMatchObject({ open: 4, done: 4, cancelled: 1 });
    // Two are open and past due. The one due today is not overdue; the cancelled one with an old due date is not either.
    expect(report.overdue).toBe(2);
    expect(report.overdueRate).toBe("50.0");
    // 4 done of 8 not cancelled.
    expect(report.completionRate).toBe("50.0");
    expect(Object.fromEntries(report.byPriority.map((row) => [row.priority, row.count]))).toEqual({ LOW: 1, MEDIUM: 1, HIGH: 1, URGENT: 1 });
    // Created: four in the period (one in its first instant), three in the one before (one in its last instant).
    expect(report.created).toEqual({ current: 4, previous: 3, comparison: { change: "up", percent: "33.3" } });
    // Completed: yesterday's last millisecond counts; tomorrow's first instant does not; one in the previous period.
    expect(report.completed).toEqual({ current: 1, previous: 1, comparison: { change: "same", percent: null } });
  });

  it("the period is whole UTC days at both ends", async () => {
    const untilYesterday = await getTaskAnalytics(org.contexts.OWNER, range({ range: "custom", from: ago(29), to: ago(1) }));
    expect(untilYesterday.completed.current).toBe(1); // 23:59:59.999 yesterday is inside
    const untilDayBefore = await getTaskAnalytics(org.contexts.OWNER, range({ range: "custom", from: ago(29), to: ago(2) }));
    expect(untilDayBefore.completed.current).toBe(0);
    const fromDayAfterStart = await getTaskAnalytics(org.contexts.OWNER, range({ range: "custom", from: ago(28), to: TODAY }));
    expect(fromDayAfterStart.created.current).toBe(3); // the task created at 00:00:00.000 on the first day is now outside
    const tomorrow = await getTaskAnalytics(org.contexts.OWNER, range({ range: "custom", from: TODAY, to: addDays(TODAY, 1) }));
    expect(tomorrow.completed.current).toBe(1); // the one completed in tomorrow's first instant
  });

  it("all time counts everything once and compares with nothing", async () => {
    const report = await getTaskAnalytics(org.contexts.OWNER, range({ range: "all" }), { detail: true });
    expect(report.created).toEqual({ current: 9, previous: null, comparison: null });
    expect(report.completed).toEqual({ current: 3, previous: null, comparison: null }); // up to the end of today
    expect(report.series!.unit).toBe("month");
    expect(report.series!.points.reduce((sum, point) => sum + point.values.created!, 0)).toBe(9);
  });

  it("a period with nothing in it reports zeros and no percentage", async () => {
    const report = await getTaskAnalytics(org.contexts.OWNER, range({ range: "custom", from: ago(200), to: ago(190) }), { detail: true });
    expect(report.created).toEqual({ current: 0, previous: 0, comparison: { change: "none", percent: null } });
    expect(report.completed.comparison).toEqual({ change: "none", percent: null });
    expect(report.series!.points.every((point) => point.values.created === 0 && point.values.completed === 0)).toBe(true);
    // Figures as of today are unaffected by the period.
    expect(report).toMatchObject({ open: 4, overdue: 2 });
  });

  it("the series agrees with the totals and places each task on its UTC day", async () => {
    const report = await getTaskAnalytics(org.contexts.OWNER, LAST_30, { detail: true });
    const points = report.series!.points;
    expect(points).toHaveLength(30);
    expect(points.reduce((sum, point) => sum + point.values.created!, 0)).toBe(report.created.current);
    expect(points.reduce((sum, point) => sum + point.values.completed!, 0)).toBe(report.completed.current);
    const on = (day: string) => points.find((point) => point.bucket === day)!.values;
    expect(on(ago(29))).toEqual({ created: 1, completed: 0 });
    expect(on(ago(1))).toEqual({ created: 0, completed: 1 });
    expect(on(TODAY)).toEqual({ created: 0, completed: 0 });
  });

  it.each(ROLES)("for %s the charts over time cover exactly the tasks and projects the totals cover, no more", async (role) => {
    // The series are separate statements from the totals. A series that drew on projects the viewer cannot
    // see would leak their activity through the shape of a chart even with every total correct.
    const context = org.contexts[role];
    for (const period of [LAST_30, range({ range: "all" }), range({ range: "90d" })]) {
      const tasks = await getTaskAnalytics(context, period, { detail: true });
      const sum = (name: string) => tasks.series!.points.reduce((total, point) => total + point.values[name]!, 0);
      expect(sum("created"), `${role} created ${period.preset}`).toBe(tasks.created.current);
      expect(sum("completed"), `${role} completed ${period.preset}`).toBe(tasks.completed.current);
      const projects = await getProjectAnalytics(context, period, { detail: true });
      expect(projects.createdSeries!.points.reduce((total, point) => total + point.values.created!, 0), `${role} projects ${period.preset}`).toBe(projects.created.current);
      expect(projects.progressBands!.reduce((total, band) => total + band.count, 0), `${role} bands`).toBe(projects.total);
    }
  });

  it("workload is by assignee for those who may see the team, with unassigned work shown", async () => {
    const report = await getTaskAnalytics(org.contexts.OWNER, LAST_30, { detail: true });
    expect(report.workloadScope).toBe("team");
    expect(report.workload!.map((row) => [row.name, row.open, row.overdue])).toEqual([
      [org.members.manager.name, 2, 1],
      [org.members.employee.name, 1, 1],
      ["Unassigned", 1, 0],
    ]);
  });

  it("a manager's figures cover only their projects", async () => {
    const report = await getTaskAnalytics(org.contexts.MANAGER, LAST_30, { detail: true });
    expect(report).toMatchObject({ scope: "own", total: 8, open: 4, done: 3, cancelled: 1, overdue: 2, workloadScope: "team" });
    expect(report.created).toMatchObject({ current: 4, previous: 3 });
    expect(report.completionRate).toBe("42.9"); // 3 of 7
  });

  it("an employee's figures cover only the project they are on, and only their own workload", async () => {
    const report = await getTaskAnalytics(org.contexts.EMPLOYEE, LAST_30, { detail: true });
    expect(report).toMatchObject({ scope: "own", total: 6, open: 3, done: 2, cancelled: 1, overdue: 1, workloadScope: "self" });
    expect(report.completionRate).toBe("40.0"); // 2 of 5
    expect(report.created).toMatchObject({ current: 4, previous: 2 });
    expect(report.workload).toEqual([{ memberId: org.members.employee.memberId, name: org.members.employee.name, isSelf: true, open: 1, overdue: 1 }]);
  });

  it("someone on no project gets zeros and undefined rates, not an error and not someone else's figures", async () => {
    const report = await getTaskAnalytics(other.contexts.EMPLOYEE, LAST_30, { detail: true });
    // In the other organization the employee is on Alpha; a brand-new member of this one is on nothing.
    expect(report.total).toBe(6);
    const fresh = await seedOrganization();
    const empty = await getTaskAnalytics(fresh.contexts.EMPLOYEE, LAST_30, { detail: true });
    expect(empty).toMatchObject({ total: 0, open: 0, overdue: 0, completionRate: null, overdueRate: null, workload: [] });
    expect(empty.created).toEqual({ current: 0, previous: 0, comparison: { change: "none", percent: null } });
    const projects = await getProjectAnalytics(fresh.contexts.EMPLOYEE, LAST_30, { detail: true });
    expect(projects).toMatchObject({ total: 0, overdue: 0, progress: [] });
  });
});

describe("the task report", () => {
  const titles = (items: { title: string }[]) => items.map((item) => item.title).sort();

  it("each filter returns exactly the tasks behind the corresponding figure", async () => {
    const owner = org.contexts.OWNER;
    const figures = await getTaskAnalytics(owner, LAST_30);

    const everything = await listTaskReport(owner, {}, LAST_30);
    expect(everything.total).toBe(figures.total);
    const open = await listTaskReport(owner, { state: "open" }, LAST_30);
    expect(open.total).toBe(figures.open);
    const overdue = await listTaskReport(owner, { state: "overdue" }, LAST_30);
    expect(overdue.total).toBe(figures.overdue);
    expect(titles(overdue.items)).toEqual([FORMULA_TITLE, "Last instant before"].sort());
    expect(overdue.items.every((item) => item.overdue)).toBe(true);
    const completed = await listTaskReport(owner, { basis: "completed" }, LAST_30);
    expect(completed.total).toBe(figures.completed.current);
    expect(titles(completed.items)).toEqual(["Done yesterday"]);
    const created = await listTaskReport(owner, { basis: "created" }, LAST_30);
    expect(created.total).toBe(figures.created.current);
    for (const row of figures.byStatus) expect((await listTaskReport(owner, { status: row.status }, LAST_30)).total, row.status).toBe(row.count);
    for (const row of figures.byPriority) expect((await listTaskReport(owner, { state: "open", priority: row.priority }, LAST_30)).total, row.priority).toBe(row.count);
    expect((await listTaskReport(owner, { state: "open", assignee: "unassigned" }, LAST_30)).total).toBe(1);
    expect((await listTaskReport(owner, { state: "open", assignee: org.members.manager.memberId }, LAST_30)).total).toBe(2);
  });

  it("never lists a task of a project the viewer cannot see, whatever is asked for", async () => {
    const employee = org.contexts.EMPLOYEE;
    const all = await listTaskReport(employee, {}, range({ range: "all" }));
    expect(all.total).toBe(6);
    expect(new Set(all.items.map((item) => item.projectName))).toEqual(new Set(["Alpha"]));
    // Asking for someone else's tasks narrows to the viewer's own, rather than exposing a per-person breakdown.
    const others = await listTaskReport(employee, { assignee: org.members.manager.memberId }, LAST_30);
    expect(titles(others.items)).toEqual([FORMULA_TITLE, "Done yesterday"].sort());
    // Another organization's member id matches nothing here.
    const foreign = await listTaskReport(org.contexts.OWNER, { assignee: other.members.employee.memberId }, LAST_30);
    expect(foreign.total).toBe(0);
    // Values outside the closed lists are ignored, not passed to the database.
    const junk = await listTaskReport(org.contexts.OWNER, { status: "EVERYTHING" as never, priority: "'; DROP TABLE tasks;--" as never, assignee: "nobody", page: -5 }, LAST_30);
    expect(junk).toMatchObject({ total: 9, page: 1 });
  });

  it("the export has the same rows as the list, neutralises formulas, and contains no ids", async () => {
    const owner = org.contexts.OWNER;
    const csv = await collect(exportTaskReport(owner, { state: "overdue" }, LAST_30));
    const rows = lines(csv);
    expect(rows[0]).toBe(TASK_EXPORT_COLUMNS.join(","));
    expect(rows).toHaveLength(3);
    // The task named like a formula arrives as text: a leading apostrophe, quoted because it contains commas and quotes.
    expect(csv).toContain(`"'=HYPERLINK(""http://evil.test"",""Click me"")",Alpha,To do,High,${org.members.employee.name},${ago(5)},Yes,${ago(4)},`);
    expect(csv).not.toMatch(/(^|,|\n)=HYPERLINK/);
    expect(csv).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-/);

    const everything = lines(await collect(exportTaskReport(owner, {}, LAST_30)));
    expect(everything).toHaveLength(1 + 9);
    const mine = lines(await collect(exportTaskReport(org.contexts.EMPLOYEE, {}, LAST_30)));
    expect(mine).toHaveLength(1 + 6);
    expect(mine.slice(1).every((row) => row.includes(",Alpha,"))).toBe(true);
  });

  it("the project export lists exactly the visible projects with their progress", async () => {
    const csv = await collect(exportProjects(org.contexts.OWNER, LAST_30));
    const rows = lines(csv);
    expect(rows[0]).toBe(PROJECT_EXPORT_COLUMNS.join(","));
    expect(rows).toHaveLength(1 + 4);
    expect(csv).toContain(`Alpha,Active,Owner,${ago(400)},${ago(14)},Yes,5,2,40.0`);
    expect(csv).toContain(`"'+SUM(1,1), with a comma",On hold,Owner,${ago(400)},,No,0,0,`);
    expect(csv).not.toContain("Archived project");
    expect(lines(await collect(exportProjects(org.contexts.EMPLOYEE, LAST_30)))).toHaveLength(1 + 1);
    expect(lines(await collect(exportProjects(org.contexts.MANAGER, LAST_30)))).toHaveLength(1 + 2);
  });
});

// ---------------------------------------------------------------------------
// Workforce
// ---------------------------------------------------------------------------

describe("workforce analytics", () => {
  it("owners and admins see headcounts, the suspended count, and who joined and was removed", async () => {
    for (const role of ["OWNER", "ADMIN"] as const) {
      const report = await getWorkforceAnalytics(org.contexts[role], LAST_30, { detail: true });
      expect(report).toMatchObject({ active: 4, suspended: 1, departments: 2, departmentsFolded: 0 });
      expect(Object.fromEntries(report.byRole.map((row) => [row.role, row.count]))).toEqual({ OWNER: 1, ADMIN: 1, MANAGER: 1, EMPLOYEE: 1 });
      // Active members only, largest department first, people without one last. The archived department is not listed.
      expect(report.byDepartment).toEqual([
        { departmentId: departments.engineering, name: "Engineering", count: 2 },
        { departmentId: departments.design, name: "Design", count: 1 },
        { departmentId: null, name: "No department", count: 1 },
      ]);
      // Joined in the period: the admin, the employee (today's first instant) and the suspended member. Before: the manager and the removed member.
      expect(report.joined).toEqual({ current: 3, previous: 2, comparison: { change: "up", percent: "50.0" } });
      expect(report.removed).toEqual({ current: 1, previous: 0, comparison: { change: "new", percent: null } });
      expect(report.joinedSeries!.points.reduce((sum, point) => sum + point.values.joined!, 0)).toBe(3);
    }
  });

  it("a manager sees active headcounts only: what is about inactive members is absent, not zero", async () => {
    const report = await getWorkforceAnalytics(org.contexts.MANAGER, LAST_30, { detail: true });
    expect(report).toMatchObject({ active: 4, departments: 2, suspended: null, joined: null, removed: null, joinedSeries: null });
    expect(report.byDepartment.map((row) => row.count)).toEqual([2, 1, 1]);
  });

  it("an employee is refused, by the service", async () => {
    await expectDomainError(getWorkforceAnalytics(org.contexts.EMPLOYEE, LAST_30), "forbidden", "insufficient_role");
    await expectDomainError(collect(exportWorkforce(org.contexts.EMPLOYEE)), "forbidden", "insufficient_role");
  });

  it("the export is counts per department and names nobody", async () => {
    const csv = await collect(exportWorkforce(org.contexts.MANAGER));
    expect(lines(csv)).toEqual(["Department,Active members", "Engineering,2", "Design,1", "(No department),1"]);
    for (const member of Object.values(org.members)) {
      expect(csv).not.toContain(member.email);
    }
  });

  it("all time has no comparison", async () => {
    const report = await getWorkforceAnalytics(org.contexts.OWNER, range({ range: "all" }));
    expect(report.joined).toEqual({ current: 6, previous: null, comparison: null });
    expect(report.removed).toMatchObject({ current: 1, previous: null, comparison: null });
  });
});

// ---------------------------------------------------------------------------
// Finance
// ---------------------------------------------------------------------------

describe("financial analytics", () => {
  const usd = (amount: string) => ({ amount, currency: "USD" });
  const rwf = (amount: string) => ({ amount, currency: "RWF" });

  it("reports each currency separately, with every figure as the finance module defines it", async () => {
    for (const role of ["OWNER", "ADMIN", "MANAGER"] as const) {
      const report = await getFinanceAnalytics(org.contexts[role], LAST_30, { detail: true });
      expect(report).toMatchObject({ invoices: true, expenses: "all" });
      expect(report.currencies.map((row) => row.currency)).toEqual(["RWF", "USD"]);
      const [francs, dollars] = report.currencies as [(typeof report.currencies)[number], (typeof report.currencies)[number]];

      // Invoiced: issued and not void, by issue date. The draft (9,999) and the voided invoice (250) are not in it.
      expect(dollars.invoiced).toEqual({ current: usd("1300.00"), count: 2, previous: usd("500.00"), comparison: { change: "up", percent: "160.0" } });
      // Payments: by payment date; the reversed 100 is not counted.
      expect(dollars.payments).toEqual({ current: usd("400.00"), count: 1, previous: usd("500.00"), comparison: { change: "down", percent: "20.0" } });
      // Outstanding and overdue are as of now: 600 left on the part-paid invoice (past due) and 300 on today's.
      expect(dollars.outstanding).toEqual({ amount: usd("900.00"), count: 2 });
      expect(dollars.overdue).toEqual({ amount: usd("600.00"), count: 1 });
      expect(Object.fromEntries(dollars.invoiceStatus!.map((row) => [row.status, row.count]))).toEqual({ DRAFT: 1, ISSUED: 1, PARTIALLY_PAID: 1, PAID: 1, VOID: 1 });

      // Expenses: submitted counts everything that left draft, by submission time; the draft (999) never counts.
      expect(dollars.expensesSubmitted).toEqual({ current: usd("180.00"), count: 3, previous: usd("70.00"), comparison: { change: "up", percent: "157.1" } });
      // Approved: by review time, approved or since paid; the rejected one is not approved.
      expect(dollars.expensesApproved).toEqual({ current: usd("50.00"), count: 1, previous: usd("70.00"), comparison: { change: "down", percent: "28.6" } });
      // Paid: by the time it was marked paid, whenever it was submitted.
      expect(dollars.expensesPaid).toEqual({ current: usd("70.00"), count: 1, previous: usd("0.00"), comparison: { change: "new", percent: null } });

      // The second currency has no decimals and its own, unrelated figures.
      expect(francs.invoiced).toEqual({ current: rwf("5000"), count: 1, previous: rwf("0"), comparison: { change: "new", percent: null } });
      expect(francs.payments!.current).toEqual(rwf("5000"));
      expect(francs.outstanding).toEqual({ amount: rwf("0"), count: 0 });
      expect(francs.expensesSubmitted).toEqual({ current: rwf("0"), count: 0, previous: rwf("2000"), comparison: { change: "down", percent: "100.0" } });
      expect(francs.expensesPaid).toMatchObject({ current: rwf("0"), previous: rwf("2000") });
    }
  });

  it("no figure anywhere mixes the two currencies", async () => {
    const report = await getFinanceAnalytics(org.contexts.OWNER, range({ range: "all" }), { detail: true });
    const serialised = JSON.stringify(report);
    // 1,800 USD invoiced in all and 5,000 RWF: 6,800 would be their sum. It appears nowhere.
    expect(report.currencies.find((row) => row.currency === "USD")!.invoiced!.current).toEqual(usd("1800.00"));
    expect(serialised).not.toContain("6800");
    for (const row of report.currencies) {
      const own = JSON.stringify(row);
      expect(own).not.toContain(row.currency === "USD" ? '"RWF"' : '"USD"');
      for (const point of row.series!.points) for (const text of Object.values(point.display)) expect(text.startsWith(`${row.currency} `)).toBe(true);
    }
  });

  it("the series agrees with the totals, to the cent, on the right days", async () => {
    const report = await getFinanceAnalytics(org.contexts.OWNER, LAST_30, { detail: true });
    const dollars = report.currencies.find((row) => row.currency === "USD")!;
    const points = dollars.series!.points;
    expect(points).toHaveLength(30);
    const on = (day: string) => points.find((point) => point.bucket === day)!;
    expect(on(ago(10)).amounts).toMatchObject({ invoiced: "1000.00", payments: "0.00" });
    expect(on(ago(10)).display.invoiced).toBe("USD 1,000.00");
    expect(on(TODAY).amounts.invoiced).toBe("300.00");
    expect(on(ago(5)).amounts.payments).toBe("400.00");
    expect(on(ago(3)).amounts.payments).toBe("0.00"); // the reversed payment's day
    expect(on(ago(8)).amounts.invoiced).toBe("0.00"); // the voided invoice's day
    expect(on(ago(2)).amounts.expensesPaid).toBe("70.00");
    const cents = (name: string) => points.reduce((sum, point) => sum + BigInt(point.amounts[name]!.replace(".", "")), 0n);
    expect(cents("invoiced")).toBe(130000n);
    expect(cents("payments")).toBe(40000n);
    expect(cents("expensesSubmitted")).toBe(18000n);
    expect(cents("expensesPaid")).toBe(7000n);
  });

  it("agrees with the finance overview and the invoice list where they measure the same thing", async () => {
    const owner = org.contexts.OWNER;
    const period = { from: ago(29), to: TODAY };
    const [analytics, overview, outstanding] = await Promise.all([
      getFinanceAnalytics(owner, LAST_30),
      getFinancialOverview(owner, period, { today: TODAY }),
      listInvoices(owner, { view: "OUTSTANDING" }),
    ]);
    for (const row of analytics.currencies) {
      const same = overview.currencies.find((candidate) => candidate.currency === row.currency)!;
      expect(row.invoiced!.current).toEqual(same.invoiced);
      expect(row.payments!.current).toEqual(same.paymentsRecorded);
      expect(row.outstanding!.amount).toEqual(same.outstanding);
      expect(row.overdue!.amount).toEqual(same.overdue);
      expect(row.expensesPaid.current).toEqual(same.paidExpenses);
    }
    expect(analytics.currencies.reduce((sum, row) => sum + row.outstanding!.count, 0)).toBe(outstanding.total);
  });

  it("an employee gets their own expenses and nothing about invoices or anyone else's money", async () => {
    const report = await getFinanceAnalytics(org.contexts.EMPLOYEE, LAST_30, { detail: true });
    expect(report).toMatchObject({ invoices: false, expenses: "own" });
    // Only the currency they have expenses in: the franc expense is the owner's.
    expect(report.currencies.map((row) => row.currency)).toEqual(["USD"]);
    const [dollars] = report.currencies as [(typeof report.currencies)[number]];
    expect(dollars).toMatchObject({ invoiced: null, payments: null, outstanding: null, overdue: null, invoiceStatus: null });
    expect(dollars.expensesSubmitted).toMatchObject({ current: usd("180.00"), count: 3, previous: usd("0.00") });
    expect(dollars.expensesApproved.current).toEqual(usd("50.00"));
    // The paid expense is the manager's: not theirs, so not counted.
    expect(dollars.expensesPaid).toMatchObject({ current: usd("0.00"), count: 0 });
    expect(Object.keys(dollars.series!.points[0]!.values).sort()).toEqual(["expensesPaid", "expensesSubmitted"]);
    const serialised = JSON.stringify(report);
    for (const hidden of ["1300.00", "400.00", "900.00", "600.00", "5000", "70.00"]) expect(serialised, hidden).not.toContain(hidden);
    // And the export is refused outright.
    await expectDomainError(collect(exportFinance(org.contexts.EMPLOYEE, LAST_30)), "forbidden", "insufficient_role");
  });

  it("the export has one row per currency and day, exact amounts, and the currency in its own column", async () => {
    const csv = await collect(exportFinance(org.contexts.MANAGER, LAST_30));
    const rows = lines(csv);
    expect(rows[0]).toBe("Period start (UTC),Period,Currency,Invoiced,Payments recorded,Expenses submitted,Expenses paid");
    expect(rows).toHaveLength(1 + 2 * 30);
    expect(rows).toContain(`${ago(10)},day,USD,1000.00,0.00,0.00,0.00`);
    expect(rows).toContain(`${ago(2)},day,RWF,5000,0,0,0`);
    expect(rows).toContain(`${ago(2)},day,USD,0.00,0.00,0.00,70.00`);
  });

  it("an organization with nothing yet reports zeros in its own currency", async () => {
    const fresh = await seedOrganization();
    const report = await getFinanceAnalytics(fresh.contexts.OWNER, LAST_30, { detail: true });
    expect(report.currencies).toHaveLength(1);
    expect(report.currencies[0]).toMatchObject({
      currency: "USD",
      invoiced: { current: usd("0.00"), count: 0, comparison: { change: "none", percent: null } },
      outstanding: { amount: usd("0.00"), count: 0 },
    });
  });
});

// ---------------------------------------------------------------------------
// Isolation
// ---------------------------------------------------------------------------

describe("tenant isolation", () => {
  it("two organizations with identical records report identical figures, and neither includes the other", async () => {
    // Every expectation above was measured with the other organization's records present.
    // Here: the two report the same numbers independently, and doubling one changes only that one.
    const before = {
      mine: await getTaskAnalytics(org.contexts.OWNER, LAST_30),
      theirs: await getTaskAnalytics(other.contexts.OWNER, LAST_30),
    };
    expect(before.mine).toEqual(before.theirs);

    await task(other.contexts.OWNER, (await listProjects(other.contexts.OWNER, { status: "ACTIVE" }))[0]!.id, "Only theirs", { created: at(ago(1)), due: ago(1) });
    const mine = await getTaskAnalytics(org.contexts.OWNER, LAST_30, { detail: true });
    const theirs = await getTaskAnalytics(other.contexts.OWNER, LAST_30, { detail: true });
    expect(mine).toMatchObject({ total: 9, open: 4, overdue: 2 });
    expect(mine.created.current).toBe(4);
    expect(theirs).toMatchObject({ total: 10, open: 5, overdue: 3 });
    expect(JSON.stringify(await listTaskReport(org.contexts.OWNER, {}, range({ range: "all" })))).not.toContain("Only theirs");
    expect(await collect(exportTaskReport(org.contexts.OWNER, {}, range({ range: "all" })))).not.toContain("Only theirs");
  });

  it("someone in two organizations gets each one's figures through that organization's context only", async () => {
    // The owner of this organization is added to the other as an employee, on none of its projects.
    await addMember(other.id, "EMPLOYEE", "ACTIVE", org.members.owner);
    const there = await contextFor(org.members.owner, other.slug);
    expect(analyticsAccess(there.role)).toMatchObject({ projects: "own", invoices: false, workforce: false });
    expect(await getProjectAnalytics(there, LAST_30)).toMatchObject({ total: 0 });
    expect((await getTaskAnalytics(there, LAST_30)).total).toBe(0);
    await expectDomainError(getWorkforceAnalytics(there, LAST_30), "forbidden", "insufficient_role");
    const finance = await getFinanceAnalytics(there, LAST_30);
    expect(finance.invoices).toBe(false);
    expect(finance.currencies.every((row) => row.invoiced === null && row.expensesSubmitted.count === 0)).toBe(true);
    // Their own organization is unaffected.
    expect((await getProjectAnalytics(org.contexts.OWNER, LAST_30)).total).toBe(4);
  });

  it("a context that was not issued by the server is refused by every analytics function", async () => {
    const forged = { ...org.contexts.OWNER, organization: { ...org.contexts.OWNER.organization, id: other.id } } as TenantContext;
    const attempts: (() => Promise<unknown>)[] = [
      () => getProjectAnalytics(forged, LAST_30),
      () => getTaskAnalytics(forged, LAST_30),
      () => getWorkforceAnalytics(forged, LAST_30),
      () => getFinanceAnalytics(forged, LAST_30),
      () => listTaskReport(forged, {}, LAST_30),
      () => collect(exportTaskReport(forged, {}, LAST_30)),
      () => collect(exportProjects(forged, LAST_30)),
      () => collect(exportWorkforce(forged)),
      () => collect(exportFinance(forged, LAST_30)),
    ];
    for (const attempt of attempts) await expect(attempt()).rejects.toThrow();
  });

  it("figures follow the role as stored now: a demoted admin's next context sees less", async () => {
    const fresh = await seedOrganization();
    await seedWork(fresh);
    expect((await getProjectAnalytics(fresh.contexts.ADMIN, LAST_30)).total).toBe(4);
    await db().organizationMember.update({ where: { id: fresh.members.admin.memberId }, data: { role: "EMPLOYEE" } });
    const demoted = await contextFor(fresh.members.admin, fresh.slug);
    // They still lead Gamma, so they still see that one project, and nothing else.
    expect((await getProjectAnalytics(demoted, LAST_30)).total).toBe(1);
    await expectDomainError(getWorkforceAnalytics(demoted, LAST_30), "forbidden", "insufficient_role");
    expect((await getFinanceAnalytics(demoted, LAST_30)).invoices).toBe(false);
    // Suspended, there is no context to ask with at all.
    await db().organizationMember.update({ where: { id: fresh.members.employee.memberId }, data: { status: "SUSPENDED" } });
    await expect(contextFor(fresh.members.employee, fresh.slug)).rejects.toThrow();
  });
});
