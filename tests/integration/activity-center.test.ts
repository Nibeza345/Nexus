import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { ACTIVITY_PAGE_SIZE, listActivity, listActivityActors, type ActivityFilter, type ActivityItem } from "@/server/activity/activity";
import { addDays } from "@/server/analytics/range";
import { db } from "@/server/db/client";
import { createDepartment, deleteDepartment, updateDepartment } from "@/server/departments/departments";
import { createClient } from "@/server/finance/clients";
import { approveExpense, createCategory, createExpense, deleteExpense, submitExpense } from "@/server/finance/expenses";
import { createInvoice, issueInvoice, recordPayment } from "@/server/finance/invoices";
import { todayUtc } from "@/server/finance/shared";
import { removeMember } from "@/server/organizations/members";
import { addProjectMember, createProject, updateProject } from "@/server/projects/projects";
import { createTask, setTaskStatus } from "@/server/projects/tasks";
import { ROLES } from "@/server/rbac/roles";
import type { TenantContext } from "@/server/tenant/context";

import { createTestPool, expectRejected, SqlState } from "./support/database";
import { contextFor, seedOrganization, type SeededOrganization } from "./support/tenancy";

/**
 * The activity timeline against a real database: what each role is shown,
 * that filters, search and counts never reach past it, and that an entry
 * says what was recorded then rather than what is true now.
 */

const pool = createTestPool();
afterAll(async () => {
  await pool.end();
  await db().$disconnect();
});

const TODAY = todayUtc();

/** Every entry a viewer gets for a filter, across all pages. */
async function all(context: TenantContext, filter: ActivityFilter = {}): Promise<ActivityItem[]> {
  const first = await listActivity(context, filter);
  const items = [...first.items];
  for (let page = 2; page <= first.pageCount; page += 1) items.push(...(await listActivity(context, { ...filter, page })).items);
  expect(items).toHaveLength(first.total);
  return items;
}
/** The stored rows behind a list of entries: what they are really about. */
async function rowsOf(items: ActivityItem[]) {
  return db().activityLog.findMany({ where: { id: { in: items.map((item) => item.id) } }, select: { id: true, action: true, entityType: true, entityId: true, actorMemberId: true } });
}

interface Seeded {
  org: SeededOrganization;
  alpha: string;
  alphaTask: string;
  secret: string;
  secretTask: string;
  department: string;
  invoiceId: string;
  invoiceNumber: string;
  employeeExpense: string;
  adminExpense: string;
}

async function seed(): Promise<Seeded> {
  const org = await seedOrganization();
  const { OWNER, ADMIN, MANAGER, EMPLOYEE } = org.contexts;
  const projectInput = (name: string) => ({ name, description: null, status: "ACTIVE" as const, startDate: "2026-01-01", dueDate: null, leadMemberId: org.members.owner.memberId });
  const taskInput = (title: string, assigneeMemberId: string | null) => ({ title, description: null, priority: "HIGH" as const, dueDate: null, assigneeMemberId });

  const { id: alpha } = await createProject(OWNER, projectInput("Alpha"));
  await addProjectMember(OWNER, alpha, org.members.manager.memberId);
  await addProjectMember(OWNER, alpha, org.members.employee.memberId);
  const { id: alphaTask } = await createTask(OWNER, alpha, taskInput("Visible task", org.members.employee.memberId));
  await setTaskStatus(EMPLOYEE, alpha, alphaTask, "IN_PROGRESS");

  const { id: secret } = await createProject(OWNER, projectInput("Secret Project"));
  const { id: secretTask } = await createTask(OWNER, secret, taskInput("Secret task", null));

  const { id: department } = await createDepartment(OWNER, { name: "Engineering", description: null, managerMemberId: org.members.manager.memberId });

  const client = await createClient(OWNER, { name: "Northwind", companyName: null, email: null, phone: null, billingAddress: null, notes: null });
  const { id: invoiceId } = await createInvoice(OWNER, {
    clientId: client.id,
    issueDate: TODAY,
    dueDate: TODAY,
    discount: null,
    taxRate: null,
    notes: null,
    items: [{ description: "Work", quantity: "1", unitPrice: "1234.50" }],
  });
  const { number: invoiceNumber } = await issueInvoice(OWNER, invoiceId);
  await recordPayment(OWNER, invoiceId, { amount: "400", paidOn: TODAY, method: "CASH", reference: null, notes: null });

  const { id: categoryId } = await createCategory(OWNER, "Travel");
  const expenseInput = (title: string) => ({ title, description: null, vendor: null, receiptReference: null, amount: "45.50", categoryId, expenseDate: TODAY });
  const { id: employeeExpense } = await createExpense(EMPLOYEE, expenseInput("Employee lunch"));
  await submitExpense(EMPLOYEE, employeeExpense);
  await approveExpense(MANAGER, employeeExpense);
  const { id: adminExpense } = await createExpense(ADMIN, expenseInput("Admin flight"));
  const { id: scrapped } = await createExpense(EMPLOYEE, expenseInput("Scrapped"));
  await deleteExpense(EMPLOYEE, scrapped);

  return { org, alpha, alphaTask, secret, secretTask, department, invoiceId, invoiceNumber, employeeExpense, adminExpense };
}

let s: Seeded;
let other: Seeded;
beforeAll(async () => {
  other = await seed();
  s = await seed();
}, 120_000);

describe("who sees which entries", () => {
  it("owners and admins see the whole trail of their organization, and nothing of any other", async () => {
    const stored = await db().activityLog.count({ where: { organizationId: s.org.id } });
    for (const role of ["OWNER", "ADMIN"] as const) {
      const page = await listActivity(s.org.contexts[role]);
      expect(page).toMatchObject({ scope: "all", total: stored });
      const items = await all(s.org.contexts[role]);
      const rows = await rowsOf(items);
      expect(rows).toHaveLength(stored);
      // Every kind of entry is there, administration included.
      expect(new Set(rows.map((row) => row.entityType))).toEqual(
        new Set(["organization", "project", "task", "department", "client", "invoice", "payment", "expense", "expense_category"]),
      );
    }
    const mine = new Set((await all(s.org.contexts.OWNER)).map((item) => item.id));
    for (const item of await all(other.org.contexts.OWNER)) expect(mine.has(item.id)).toBe(false);
  });

  it("a manager sees their projects' entries, finance and expenses, but no administration and no project they are not on", async () => {
    const page = await listActivity(s.org.contexts.MANAGER);
    expect(page.scope).toBe("own");
    const rows = await rowsOf(await all(s.org.contexts.MANAGER));
    expect(new Set(rows.map((row) => row.entityType))).toEqual(new Set(["project", "task", "client", "invoice", "payment", "expense", "expense_category"]));
    const about = new Set(rows.map((row) => row.entityId));
    expect(about.has(s.alpha)).toBe(true);
    expect(about.has(s.alphaTask)).toBe(true);
    expect(about.has(s.employeeExpense)).toBe(true);
    expect(about.has(s.adminExpense)).toBe(true);
    expect(about.has(s.invoiceId)).toBe(true);
    // Not the project they are not on, nor its task, nor the department they manage, nor the organization's own entries.
    expect(about.has(s.secret)).toBe(false);
    expect(about.has(s.secretTask)).toBe(false);
    expect(about.has(s.department)).toBe(false);
    expect(rows.some((row) => row.action.startsWith("department.") || row.action.startsWith("organization.") || row.action.startsWith("member."))).toBe(false);
  });

  it("an employee sees entries about the projects they are on and their own expenses, and nothing financial or about anyone else", async () => {
    const items = await all(s.org.contexts.EMPLOYEE);
    const rows = await rowsOf(items);
    expect(new Set(rows.map((row) => row.entityType))).toEqual(new Set(["project", "task", "expense"]));
    const self = s.org.members.employee.memberId;
    for (const row of rows) {
      if (row.entityType === "project") expect(row.entityId).toBe(s.alpha);
      if (row.entityType === "task") expect(row.entityId).toBe(s.alphaTask);
      // Their own expense, or something they did themselves (the draft they deleted).
      if (row.entityType === "expense") expect(row.entityId === s.employeeExpense || row.actorMemberId === self).toBe(true);
    }
    const actions = rows.map((row) => row.action).sort();
    expect(actions).toContain("expense.deleted");
    expect(actions).toContain("expense.approved");
    expect(rows.some((row) => row.entityId === s.adminExpense)).toBe(false);
    const text = JSON.stringify(items);
    for (const hidden of ["Secret", s.invoiceNumber, "1,234.50", "Northwind", "Admin flight", "Engineering"]) expect(text, hidden).not.toContain(hidden);
  });

  it("no filter, search or page reaches past what the viewer may see, and totals count only that", async () => {
    const employee = s.org.contexts.EMPLOYEE;
    const visible = new Set((await all(employee)).map((item) => item.id));
    const probes: ActivityFilter[] = [
      { category: "finance" },
      { category: "organization" },
      { category: "departments" },
      { entityType: "invoice" },
      { entityType: "payment" },
      { entityType: "member" },
      { entityType: "department" },
      { search: s.invoiceNumber },
      { search: "Engineering" },
      { search: "issued" },
      { search: "payment" },
      { actor: s.org.members.admin.memberId },
      { page: 999 },
    ];
    for (const probe of probes) {
      const result = await listActivity(employee, probe);
      for (const item of result.items) expect(visible.has(item.id), JSON.stringify(probe)).toBe(true);
      if (probe.page === undefined) expect(result.total, JSON.stringify(probe)).toBe(result.items.length);
    }
    for (const probe of probes.slice(0, 10)) expect((await listActivity(employee, probe)).total, JSON.stringify(probe)).toBe(0);
    // The owner's entries that the employee can see are only those about the project they share.
    const byOwner = await rowsOf(await all(employee, { actor: s.org.members.owner.memberId }));
    expect(byOwner.length).toBeGreaterThan(0);
    for (const row of byOwner) expect([s.alpha, s.alphaTask]).toContain(row.entityId);

    // A manager cannot reach the secret project or administration through search or filters either.
    const manager = s.org.contexts.MANAGER;
    for (const probe of [{ category: "organization" }, { category: "departments" }, { entityType: "department" }, { search: "Engineering" }] as ActivityFilter[]) {
      expect((await listActivity(manager, probe)).total, JSON.stringify(probe)).toBe(0);
    }
    const managerRows = await rowsOf(await all(manager, { category: "projects" }));
    expect(managerRows.every((row) => row.entityId === s.alpha)).toBe(true);
  });

  it.each(ROLES)("for %s, a link is offered only to a record that role can open", async (role) => {
    const items = await all(s.org.contexts[role]);
    const paths = items.map((item) => item.target?.path).filter((path): path is string => typeof path === "string");
    const allowed: Record<(typeof ROLES)[number], RegExp> = {
      OWNER: /^\/(projects|departments|employees|finance|members)/,
      ADMIN: /^\/(projects|departments|employees|finance|members)/,
      MANAGER: /^\/(projects|finance\/(clients|invoices|expenses)\/)/,
      EMPLOYEE: /^\/(projects|finance\/expenses\/)/,
    };
    for (const path of paths) expect(path, `${role} ${path}`).toMatch(allowed[role]);
    if (role === "EMPLOYEE" || role === "MANAGER") {
      expect(paths.some((path) => path.includes(s.secret))).toBe(false);
      // Expense categories are named for a manager but lead nowhere they may not go.
      expect(paths).not.toContain("/finance/expenses/categories");
    }
    if (role === "EMPLOYEE") expect(paths.some((path) => path.includes(s.adminExpense) || path.includes("/finance/invoices"))).toBe(false);
  });
});

describe("filters, search and pages", () => {
  it("filters by category, by what an entry is about, by who did it and by day", async () => {
    const owner = s.org.contexts.OWNER;
    const total = (await listActivity(owner)).total;

    const tasks = await rowsOf(await all(owner, { category: "tasks" }));
    expect(tasks.length).toBeGreaterThan(0);
    expect(tasks.every((row) => row.action.startsWith("task."))).toBe(true);
    const invoices = await rowsOf(await all(owner, { entityType: "invoice" }));
    expect(invoices.map((row) => row.action).sort()).toEqual(["invoice.created", "invoice.issued"]);
    const both = await rowsOf(await all(owner, { category: "expenses", entityType: "expense_category" }));
    expect(both.map((row) => row.action)).toEqual(["expense_category.created"]);

    const byEmployee = await all(owner, { actor: s.org.members.employee.memberId });
    expect(byEmployee.length).toBeGreaterThan(0);
    expect(byEmployee.every((item) => item.actor.name === s.org.members.employee.name && item.actor.kind === "member")).toBe(true);
    const mine = await all(owner, { actor: "me" });
    expect(mine.every((item) => item.actor.isSelf)).toBe(true);
    expect(mine.length + byEmployee.length).toBeLessThanOrEqual(total);

    // Whole UTC days, both ends included.
    expect((await listActivity(owner, { from: TODAY, to: TODAY })).total).toBe(total);
    expect((await listActivity(owner, { from: addDays(TODAY, 1) })).total).toBe(0);
    expect((await listActivity(owner, { to: addDays(TODAY, -1) })).total).toBe(0);
    expect((await listActivity(owner, { from: addDays(TODAY, -7), to: addDays(TODAY, 7) })).total).toBe(total);
  });

  it("ignores values that are not on its lists, rather than passing them on", async () => {
    const owner = s.org.contexts.OWNER;
    const total = (await listActivity(owner)).total;
    const junk = { category: "everything", entityType: "'; DROP TABLE activity_logs;--", actor: "nobody", from: "2026-02-30", to: "yesterday", page: -4 } as unknown as ActivityFilter;
    expect(await listActivity(owner, junk)).toMatchObject({ total, page: 1 });
    expect((await listActivity(owner, { search: "   " })).total).toBe(total);
  });

  it("searches the kind of event, the names and numbers the entry recorded, and the actor's name", async () => {
    const owner = s.org.contexts.OWNER;
    expect((await rowsOf(await all(owner, { search: "approved" }))).map((row) => row.action)).toEqual(["expense.approved"]);
    expect((await rowsOf(await all(owner, { search: s.invoiceNumber }))).map((row) => row.action)).toEqual(["invoice.issued"]);
    expect((await rowsOf(await all(owner, { search: s.invoiceNumber.toLowerCase() }))).length).toBe(1);
    expect((await rowsOf(await all(owner, { search: "engineering" }))).map((row) => row.action)).toEqual(["department.created"]);
    const byName = await all(owner, { search: s.org.members.manager.name });
    expect(byName.length).toBeGreaterThan(0);
    expect(byName.every((item) => item.actor.name === s.org.members.manager.name)).toBe(true);
    // Wildcards are literal characters; record names the trail does not hold are not found.
    for (const term of ["%", "_", "Northwind", "Visible task", "Secret Project", "Employee lunch"]) expect((await listActivity(owner, { search: term })).total, term).toBe(0);
  });

  it("pages are newest first, do not overlap, and a page that does not exist is the last", async () => {
    const owner = s.org.contexts.OWNER;
    // Enough further events to need more than one page.
    for (const status of ["IN_REVIEW", "DONE", "TODO", "IN_PROGRESS", "IN_REVIEW", "DONE", "TODO", "IN_PROGRESS"] as const) {
      await setTaskStatus(owner, s.alpha, s.alphaTask, status);
    }
    const first = await listActivity(owner);
    expect(first.total).toBeGreaterThan(ACTIVITY_PAGE_SIZE);
    expect(first.items).toHaveLength(ACTIVITY_PAGE_SIZE);
    const second = await listActivity(owner, { page: 2 });
    const ids = new Set(first.items.map((item) => item.id));
    expect(second.items.some((item) => ids.has(item.id))).toBe(false);
    expect(first.items.length + second.items.length).toBe(Math.min(first.total, 2 * ACTIVITY_PAGE_SIZE));
    const times = [...first.items, ...second.items].map((item) => item.createdAt.getTime());
    expect(times).toEqual([...times].sort((a, b) => b - a));
    expect(first.items[0]).toMatchObject({ action: "task.status_changed", summary: "Moved a task from to do to in progress." });
    expect((await listActivity(owner, { page: 999 })).page).toBe(first.pageCount);
  });
});

describe("what an entry says", () => {
  it("presents actor, kind of event, sentence and the record as it is now", async () => {
    const owner = s.org.contexts.OWNER;
    const [issued] = await all(owner, { search: s.invoiceNumber });
    expect(issued).toMatchObject({
      action: "invoice.issued",
      label: "Invoice issued",
      category: "finance",
      actor: { name: "Owner", kind: "member", isSelf: true },
      summary: `Issued invoice ${s.invoiceNumber} for USD 1,234.50.`,
      target: { kind: "Invoice", currentName: s.invoiceNumber, path: `/finance/invoices/${s.invoiceId}` },
    });
    const [payment] = await all(owner, { entityType: "payment" });
    expect(payment).toMatchObject({ summary: "Recorded a payment of USD 400.00 (cash).", target: { kind: "Invoice", path: `/finance/invoices/${s.invoiceId}` } });
    const [approved] = await all(owner, { search: "approved" });
    expect(approved).toMatchObject({
      actor: { name: s.org.members.manager.name, isSelf: false },
      summary: `Approved an expense of USD 45.50 filed by ${s.org.members.employee.name}.`,
      target: { kind: "Expense", currentName: "Employee lunch", path: `/finance/expenses/${s.employeeExpense}` },
    });
    const created = (await all(owner, { entityType: "task" })).find((item) => item.action === "task.created" && item.target?.path?.includes(s.alphaTask));
    expect(created).toMatchObject({ summary: `Created a task (high priority), assigned to ${s.org.members.employee.name}.`, target: { kind: "Task", currentName: "Visible task" } });
  });

  it("does not rewrite the past: renaming a record changes only what it is called now", async () => {
    const owner = s.org.contexts.OWNER;
    const before = (await all(owner, { entityType: "project" })).filter((item) => item.target?.path === `/projects/${s.alpha}`).map((item) => [item.id, item.summary]);
    await updateProject(owner, s.alpha, { name: "Renamed Later", description: null, status: "ACTIVE", startDate: "2026-01-01", dueDate: null, leadMemberId: s.org.members.owner.memberId });
    await updateDepartment(owner, s.department, { name: "Platform", description: null, managerMemberId: s.org.members.manager.memberId });

    const after = (await all(owner, { entityType: "project" })).filter((item) => item.target?.path === `/projects/${s.alpha}`);
    // Every earlier sentence is word for word what it was, and none of them names the project, old or new.
    const sentences = new Map(after.map((item) => [item.id, item.summary]));
    for (const [id, summary] of before) expect(sentences.get(id as string)).toBe(summary);
    for (const item of after) {
      expect(item.summary).not.toMatch(/Alpha|Renamed Later/);
      // The current name is given separately, as the current name.
      expect(item.target).toMatchObject({ kind: "Project", currentName: "Renamed Later" });
    }
    expect(after.some((item) => item.action === "project.updated" && item.summary === "Changed a project’s name.")).toBe(true);

    // A name the trail did record stays as it was recorded.
    const department = await all(owner, { entityType: "department" });
    const created = department.find((item) => item.action === "department.created")!;
    expect(created.summary).toBe("Created the department “Engineering”.");
    expect(created.target).toMatchObject({ currentName: "Platform" });
  });

  it("a record that no longer exists has no link, and the sentence about it stands", async () => {
    const owner = s.org.contexts.OWNER;
    await updateDepartment(owner, s.department, { name: "Platform", description: null, managerMemberId: null });
    await deleteDepartment(owner, s.department);
    const entries = await all(owner, { entityType: "department" });
    expect(entries.map((item) => item.action)).toContain("department.deleted");
    for (const item of entries) expect(item.target).toBeNull();
    expect(entries.find((item) => item.action === "department.deleted")!.summary).toBe("Deleted the department “Platform”.");
    expect(entries.find((item) => item.action === "department.created")!.summary).toBe("Created the department “Engineering”.");

    // The employee's deleted draft: still in their own history, with nothing to open.
    const deleted = (await all(s.org.contexts.EMPLOYEE)).find((item) => item.action === "expense.deleted");
    expect(deleted).toMatchObject({ summary: "Deleted a draft expense.", target: null, actor: { isSelf: true } });
  });

  it("someone who reviewed an expense and was later demoted keeps their own action in view, but not the expense", async () => {
    const fresh = await seed();
    const { org } = fresh;
    // The manager approved the employee's expense. Now they are an employee themselves.
    await db().organizationMember.update({ where: { id: org.members.manager.memberId }, data: { role: "EMPLOYEE" } });
    const demoted = await contextFor(org.members.manager, org.slug);

    const entries = await all(demoted, { entityType: "expense" });
    // Only what they did themselves: the approval. Not the rest of that expense's history, nor anyone else's expenses.
    expect(entries.map((item) => item.action)).toEqual(["expense.approved"]);
    const [approval] = entries;
    expect(approval!.actor).toMatchObject({ isSelf: true });
    // The sentence is what was recorded. The expense's title and a way to open it are not offered: it is not theirs to open.
    expect(approval!.target).toBeNull();
    expect(JSON.stringify(entries)).not.toContain("Employee lunch");
    expect(JSON.stringify(entries)).not.toContain(fresh.employeeExpense);
  });

  it("a removed member is named only to those who may still see them", async () => {
    const fresh = await seed();
    const { org } = fresh;
    await removeMember(org.contexts.OWNER, org.members.employee.memberId);
    const name = org.members.employee.name;

    // The owner may see removed members: the history reads as it did.
    const forOwner = await all(org.contexts.OWNER);
    expect(forOwner.some((item) => item.actor.name === name && item.actor.kind === "member")).toBe(true);
    expect(forOwner.some((item) => item.summary.includes(name))).toBe(true);
    expect((await listActivityActors(org.contexts.OWNER)).map((actor) => actor.memberId)).toContain(org.members.employee.memberId);

    // A manager may not: the entries remain, without the name.
    const forManager = await all(org.contexts.MANAGER);
    expect(JSON.stringify(forManager)).not.toContain(name);
    expect(forManager.some((item) => item.actor.kind === "former" && item.actor.name === "A former member")).toBe(true);
    expect(forManager.some((item) => item.summary === "Created a task (high priority), assigned to a former member.")).toBe(true);
    // Nor can they single that person out by filtering or searching for them.
    expect((await listActivityActors(org.contexts.MANAGER)).map((actor) => actor.memberId)).not.toContain(org.members.employee.memberId);
    expect((await listActivity(org.contexts.MANAGER, { actor: org.members.employee.memberId })).total).toBe(0);
    expect((await listActivity(org.contexts.MANAGER, { search: name })).total).toBe(0);
    expect((await listActivity(org.contexts.OWNER, { search: name })).total).toBeGreaterThan(0);
  });
});

describe("the trail itself", () => {
  it("cannot be edited or deleted, by anyone, through anything", async () => {
    const [entry] = await db().activityLog.findMany({ where: { organizationId: s.org.id }, take: 1 });
    const appendOnly = { code: SqlState.appendOnlyViolation };
    await expectRejected(pool.query(`UPDATE activity_logs SET action = 'task.created' WHERE id = $1`, [entry!.id]), appendOnly);
    await expectRejected(pool.query(`UPDATE activity_logs SET metadata = '{}' WHERE id = $1`, [entry!.id]), appendOnly);
    await expectRejected(pool.query(`DELETE FROM activity_logs WHERE id = $1`, [entry!.id]), appendOnly);
    await expectRejected(pool.query(`TRUNCATE activity_logs`), appendOnly);
    // And this module offers nothing that writes: reading the timeline many times changes no row.
    const count = await db().activityLog.count({ where: { organizationId: s.org.id } });
    await Promise.all(ROLES.map((role) => all(s.org.contexts[role])));
    expect(await db().activityLog.count({ where: { organizationId: s.org.id } })).toBe(count);
    const exported = await import("@/server/activity/activity");
    expect(Object.keys(exported).sort()).toEqual(["ACTIVITY_PAGE_SIZE", "listActivity", "listActivityActors"]);
  });

  it("a context that was not issued by the server is refused", async () => {
    const forged = { ...s.org.contexts.OWNER, organization: { ...s.org.contexts.OWNER.organization, id: other.org.id } } as TenantContext;
    await expect(listActivity(forged)).rejects.toThrow();
    await expect(listActivityActors(forged)).rejects.toThrow();
  });
});
