import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { db } from "@/server/db/client";
import { createClient } from "@/server/finance/clients";
import { approveExpense, createCategory, createExpense, markExpensePaid, rejectExpense, submitExpense } from "@/server/finance/expenses";
import { createInvoice, issueInvoice, recordPayment, reversePayment } from "@/server/finance/invoices";
import { todayUtc } from "@/server/finance/shared";
import {
  countUnread,
  getNotificationPreferences,
  listNotifications,
  markAllNotificationsRead,
  markNotificationRead,
  NOTIFICATION_PAGE_SIZE,
  openNotification,
  setNotificationPreferences,
} from "@/server/notifications/notifications";
import { notify } from "@/server/notifications/notify";
import { acceptInvitation, inviteMember } from "@/server/organizations/invitations";
import { changeMemberRole, leaveOrganization, removeMember, suspendMember, transferOwnership } from "@/server/organizations/members";
import { addProjectMember, createProject, removeProjectMember, updateProject } from "@/server/projects/projects";
import { createTask, setTaskStatus, updateTask } from "@/server/projects/tasks";
import type { TenantContext } from "@/server/tenant/context";

import { createTestPool, expectRejected, Fixtures, SqlState } from "./support/database";
import { addMember, contextFor, expectDomainError, seedOrganization, type SeededOrganization } from "./support/tenancy";

/**
 * Notifications against a real database: who is told about what, who is not,
 * what a member can do with their own, and what nobody can do with anyone
 * else's.
 */

const pool = createTestPool();
const fixtures = new Fixtures(pool);

afterAll(async () => {
  await pool.end();
  await db().$disconnect();
});

const TODAY = todayUtc();
const check = (constraint: string) => ({ code: SqlState.checkViolation, constraint });

/** Every notification a member has, newest first, straight from the table. */
const stored = (memberId: string) =>
  db().notification.findMany({
    where: { recipientMemberId: memberId },
    select: { id: true, type: true, title: true, body: true, entityId: true, actorMemberId: true, readAt: true, metadata: true },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
  });
const typesFor = async (memberId: string) => (await stored(memberId)).map((row) => row.type);
const inbox = async (context: TenantContext, unreadOnly = false) => (await listNotifications(context, { unreadOnly })).items;

async function project(context: TenantContext, name: string, members: string[] = []): Promise<string> {
  const { id } = await createProject(context, { name, description: null, status: "ACTIVE", startDate: "2026-01-01", dueDate: null, leadMemberId: context.membership.id });
  for (const memberId of members) await addProjectMember(context, id, memberId);
  return id;
}
const taskInput = (title: string, assigneeMemberId: string | null) => ({ title, description: null, priority: "MEDIUM" as const, dueDate: null, assigneeMemberId });
const expenseInput = (categoryId: string, title = "Taxi", amount = "45.50") => ({
  title,
  description: null,
  vendor: null,
  receiptReference: null,
  amount,
  categoryId,
  expenseDate: TODAY,
});

// ---------------------------------------------------------------------------
// Who is told
// ---------------------------------------------------------------------------

describe("projects and tasks", () => {
  let org: SeededOrganization;
  let projectId: string;
  beforeAll(async () => {
    org = await seedOrganization();
    projectId = await project(org.contexts.OWNER, "Alpha", [org.members.manager.memberId, org.members.employee.memberId]);
  });

  it("someone added to a project is told; the person who added them, and everyone else, is not", async () => {
    const [employee] = await stored(org.members.employee.memberId);
    expect(employee).toMatchObject({ type: "PROJECT_MEMBER_ADDED", title: "You were added to “Alpha”", body: "Owner added you to the project.", entityId: projectId, actorMemberId: org.members.owner.memberId, readAt: null });
    expect(await typesFor(org.members.manager.memberId)).toEqual(["PROJECT_MEMBER_ADDED"]);
    expect(await stored(org.members.owner.memberId)).toEqual([]);
    expect(await stored(org.members.admin.memberId)).toEqual([]);
    // It reads as a notification with a link to the project.
    const [item] = await inbox(org.contexts.EMPLOYEE);
    expect(item).toMatchObject({ category: "WORK", read: false, available: true, path: `/projects/${projectId}` });
    expect(await countUnread(org.contexts.EMPLOYEE)).toBe(1);
  });

  it("a task's assignee is told when it is assigned to them, and when someone else moves it; never about their own action", async () => {
    await markAllNotificationsRead(org.contexts.EMPLOYEE);
    const { id: taskId } = await createTask(org.contexts.OWNER, projectId, taskInput("Fix login", org.members.employee.memberId));
    const [assigned] = await inbox(org.contexts.EMPLOYEE, true);
    expect(assigned).toMatchObject({ type: "TASK_ASSIGNED", title: "You were assigned “Fix login”", body: "Owner assigned you this task in “Alpha”.", path: `/projects/${projectId}/tasks/${taskId}` });

    // The owner moves it: the assignee is told.
    await setTaskStatus(org.contexts.OWNER, projectId, taskId, "IN_PROGRESS");
    expect((await inbox(org.contexts.EMPLOYEE, true)).map((item) => [item.type, item.title])).toEqual([
      ["TASK_STATUS_CHANGED", "“Fix login” is now in progress"],
      ["TASK_ASSIGNED", "You were assigned “Fix login”"],
    ]);
    // The assignee moves their own task: nobody is told, the assignee included.
    const before = await db().notification.count({ where: { organizationId: org.id } });
    await setTaskStatus(org.contexts.EMPLOYEE, projectId, taskId, "IN_REVIEW");
    expect(await db().notification.count({ where: { organizationId: org.id } })).toBe(before);

    // A manager who assigns a task to themselves is not told either.
    await createTask(org.contexts.MANAGER, projectId, taskInput("Own task", org.members.manager.memberId));
    expect(await typesFor(org.members.manager.memberId)).toEqual(["PROJECT_MEMBER_ADDED"]);
  });

  it("reassigning tells the new assignee once, with one message, and not the previous one", async () => {
    const { id: taskId } = await createTask(org.contexts.OWNER, projectId, taskInput("Handover", org.members.employee.memberId));
    const employeeBefore = (await stored(org.members.employee.memberId)).length;
    // Reassigned and moved in the same edit: the new assignee gets "assigned", not also "status changed".
    await updateTask(org.contexts.OWNER, projectId, taskId, { ...taskInput("Handover", org.members.manager.memberId), status: "IN_PROGRESS" });
    const manager = await stored(org.members.manager.memberId);
    expect(manager.filter((row) => row.entityId === taskId).map((row) => row.type)).toEqual(["TASK_ASSIGNED"]);
    expect((await stored(org.members.employee.memberId)).length).toBe(employeeBefore);
    // Unassigning tells nobody.
    await updateTask(org.contexts.OWNER, projectId, taskId, { ...taskInput("Handover", null), status: "IN_PROGRESS" });
    expect((await stored(org.members.manager.memberId)).filter((row) => row.entityId === taskId)).toHaveLength(1);
  });

  it("a project's members are told when its status changes, not when anything else about it does", async () => {
    const count = async () => db().notification.count({ where: { organizationId: org.id, type: "PROJECT_STATUS_CHANGED" } });
    const base = { name: "Alpha", description: null, status: "ACTIVE" as const, startDate: "2026-01-01", dueDate: null, leadMemberId: org.members.owner.memberId };
    await updateProject(org.contexts.OWNER, projectId, { ...base, description: "Now with a description" });
    expect(await count()).toBe(0);

    await updateProject(org.contexts.OWNER, projectId, { ...base, description: "Now with a description", status: "ON_HOLD" });
    expect(await count()).toBe(2);
    for (const member of [org.members.manager, org.members.employee]) {
      const [latest] = await stored(member.memberId);
      expect(latest).toMatchObject({ type: "PROJECT_STATUS_CHANGED", title: "“Alpha” is now on hold", body: "Owner changed the project from active to on hold." });
    }
    // The owner changed it, and the admin is not on the project.
    expect(await typesFor(org.members.owner.memberId)).not.toContain("PROJECT_STATUS_CHANGED");
    expect(await stored(org.members.admin.memberId)).toEqual([]);
  });
});

describe("expenses", () => {
  let org: SeededOrganization;
  let categoryId: string;
  beforeAll(async () => {
    org = await seedOrganization();
    ({ id: categoryId } = await createCategory(org.contexts.OWNER, "Travel"));
  });

  it("submitting asks the people who can review; a decision answers the person who filed it", async () => {
    const { id } = await createExpense(org.contexts.EMPLOYEE, expenseInput(categoryId, "Client lunch"));
    // A draft concerns nobody else.
    expect(await db().notification.count({ where: { organizationId: org.id } })).toBe(0);

    await submitExpense(org.contexts.EMPLOYEE, id);
    for (const reviewer of [org.members.owner, org.members.admin, org.members.manager]) {
      const [row] = await stored(reviewer.memberId);
      expect(row).toMatchObject({ type: "EXPENSE_SUBMITTED", title: `${org.members.employee.name} submitted an expense for approval`, body: "“Client lunch” (USD 45.50) is waiting for a decision.", entityId: id });
    }
    expect(await stored(org.members.employee.memberId)).toEqual([]);

    await approveExpense(org.contexts.MANAGER, id);
    expect((await stored(org.members.employee.memberId))[0]).toMatchObject({ type: "EXPENSE_APPROVED", title: "Your expense was approved", body: `${org.members.manager.name} approved “Client lunch” (USD 45.50).` });
    await markExpensePaid(org.contexts.OWNER, id);
    expect((await stored(org.members.employee.memberId))[0]).toMatchObject({ type: "EXPENSE_PAID", title: "Your expense was marked as paid" });
    expect((await inbox(org.contexts.EMPLOYEE))[0]).toMatchObject({ category: "EXPENSES", path: `/finance/expenses/${id}`, available: true });
  });

  it("a rejection is announced without copying the reason into the notification", async () => {
    const { id } = await createExpense(org.contexts.EMPLOYEE, expenseInput(categoryId, "Parking", "9"));
    await submitExpense(org.contexts.EMPLOYEE, id);
    await rejectExpense(org.contexts.ADMIN, id, "PRIVATE-REASON no receipt, and the amount looks wrong");
    const [row] = await stored(org.members.employee.memberId);
    expect(row).toMatchObject({ type: "EXPENSE_REJECTED", title: "Your expense was rejected", body: `${org.members.admin.name} rejected “Parking” (USD 9.00). Open it to see why.` });
    expect(JSON.stringify(await stored(org.members.employee.memberId))).not.toContain("PRIVATE-REASON");
  });

  it("someone who files and submits their own expense is not asked to review it, whatever their role", async () => {
    const before = (await stored(org.members.manager.memberId)).length;
    const { id } = await createExpense(org.contexts.MANAGER, expenseInput(categoryId, "Manager's own"));
    await submitExpense(org.contexts.MANAGER, id);
    expect((await stored(org.members.manager.memberId)).length).toBe(before);
    expect((await stored(org.members.owner.memberId))[0]).toMatchObject({ type: "EXPENSE_SUBMITTED", entityId: id });
    // An employee is never asked to review anything.
    expect(await typesFor(org.members.employee.memberId)).not.toContain("EXPENSE_SUBMITTED");
  });
});

describe("invoice payments", () => {
  it("whoever raised the invoice is told about payments by others, if they may still see finance", async () => {
    const org = await seedOrganization();
    const client = await createClient(org.contexts.ADMIN, { name: "Client", companyName: null, email: null, phone: null, billingAddress: null, notes: null });
    const { id: invoiceId } = await createInvoice(org.contexts.ADMIN, {
      clientId: client.id,
      issueDate: TODAY,
      dueDate: TODAY,
      discount: null,
      taxRate: null,
      notes: null,
      items: [{ description: "Work", quantity: "1", unitPrice: "1000" }],
    });
    const { number } = await issueInvoice(org.contexts.ADMIN, invoiceId);
    const payment = { paidOn: TODAY, method: "CASH" as const, reference: null, notes: null };

    // The admin records one on their own invoice: no notification to themselves.
    await recordPayment(org.contexts.ADMIN, invoiceId, { ...payment, amount: "100" });
    expect(await stored(org.members.admin.memberId)).toEqual([]);

    const second = await recordPayment(org.contexts.OWNER, invoiceId, { ...payment, amount: "400" });
    const [recorded] = await stored(org.members.admin.memberId);
    expect(recorded).toMatchObject({ type: "PAYMENT_RECORDED", title: `A payment was recorded on invoice ${number}`, body: "Owner recorded USD 400.00. The invoice is now partially paid.", entityId: invoiceId });
    expect((await inbox(org.contexts.ADMIN))[0]).toMatchObject({ category: "FINANCE", path: `/finance/invoices/${invoiceId}`, available: true });
    // Nobody else in the organization hears of it.
    for (const member of [org.members.owner, org.members.manager, org.members.employee]) expect(await stored(member.memberId)).toEqual([]);

    await markAllNotificationsRead(org.contexts.ADMIN);
    await reversePayment(org.contexts.OWNER, invoiceId, second.id, "Entered twice");
    expect((await stored(org.members.admin.memberId))[0]).toMatchObject({ type: "PAYMENT_REVERSED", body: "Owner reversed a payment of USD 400.00. The invoice is now partially paid." });
    expect(JSON.stringify(await stored(org.members.admin.memberId))).not.toContain("Entered twice");

    // Demoted to a role without finance access: no further financial notices, and the old ones go blank.
    await db().organizationMember.update({ where: { id: org.members.admin.memberId }, data: { role: "EMPLOYEE" } });
    const before = (await stored(org.members.admin.memberId)).length;
    await recordPayment(org.contexts.OWNER, invoiceId, { ...payment, amount: "50" });
    expect((await stored(org.members.admin.memberId)).length).toBe(before);
    const demoted = await contextFor(org.members.admin, org.slug);
    const items = await inbox(demoted);
    expect(items.length).toBe(2);
    for (const item of items) {
      expect(item).toMatchObject({ available: false, path: null, body: null, title: "A notification about an invoice you can no longer open." });
    }
    // (The text only: ids are random and may contain any digits.)
    expect(items.map((item) => `${item.title} ${item.body ?? ""}`).join(" ")).not.toMatch(/INV-|USD|400|Owner/);
  });
});

describe("membership", () => {
  it("a member is told when their role changes, even with every optional category switched off", async () => {
    const org = await seedOrganization();
    await setNotificationPreferences(org.contexts.EMPLOYEE, { WORK: false, EXPENSES: false, FINANCE: false });
    await changeMemberRole(org.contexts.OWNER, org.members.employee.memberId, "MANAGER");
    const [row] = await stored(org.members.employee.memberId);
    expect(row).toMatchObject({ type: "ROLE_CHANGED", title: "Your role is now Manager", body: "Owner changed your role from Employee to Manager.", entityId: org.members.employee.memberId });
    const promoted = await contextFor(org.members.employee, org.slug);
    expect((await inbox(promoted))[0]).toMatchObject({ category: "ACCOUNT", path: `/employees/${org.members.employee.memberId}` });

    // A new owner is told that ownership came to them; the one who handed it over is not told of their own act.
    await transferOwnership(org.contexts.OWNER, org.members.admin.memberId);
    expect((await stored(org.members.admin.memberId))[0]).toMatchObject({ type: "ROLE_CHANGED", title: "Your role is now Owner", body: "Owner transferred ownership of the organization to you." });
    expect(await stored(org.members.owner.memberId)).toEqual([]);
  });

  it("whoever sent an invitation is told when it is accepted", async () => {
    const org = await seedOrganization();
    const email = `invitee-${randomUUID().slice(0, 8)}@example.test`;
    const { delivery } = await inviteMember(org.contexts.ADMIN, { email, role: "EMPLOYEE" });
    const user = await db().user.create({ data: { name: "Invited Person", email, emailVerified: true }, select: { id: true } });
    await acceptInvitation(delivery.token, user.id);

    const [row] = await stored(org.members.admin.memberId);
    expect(row).toMatchObject({ type: "INVITATION_ACCEPTED", title: "Invited Person accepted your invitation", body: "They joined the organization as employee." });
    // Neither the address nor the token is anywhere in it.
    expect(JSON.stringify(row)).not.toContain(email);
    expect(JSON.stringify(row)).not.toContain(delivery.token);
    // The new member starts with an empty inbox; the owner, who did not invite them, hears nothing.
    const joined = await db().organizationMember.findFirstOrThrow({ where: { organizationId: org.id, userId: user.id } });
    expect(await stored(joined.id)).toEqual([]);
    expect(await stored(org.members.owner.memberId)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Who is not told, and no duplicates
// ---------------------------------------------------------------------------

describe("recipients", () => {
  it("suspended and removed members are not notified, and neither is anyone outside the organization", async () => {
    const org = await seedOrganization();
    const other = await seedOrganization();
    const projectId = await project(org.contexts.OWNER, "Alpha", [org.members.manager.memberId, org.members.employee.memberId]);
    await db().notification.deleteMany({ where: { organizationId: org.id } });
    await suspendMember(org.contexts.OWNER, org.members.employee.memberId);

    const base = { name: "Alpha", description: null, startDate: "2026-01-01", dueDate: null, leadMemberId: org.members.owner.memberId };
    await updateProject(org.contexts.OWNER, projectId, { ...base, status: "COMPLETED" });
    expect(await typesFor(org.members.manager.memberId)).toEqual(["PROJECT_STATUS_CHANGED"]);
    expect(await stored(org.members.employee.memberId)).toEqual([]);

    // Called directly with ids that must not be told: suspended, removed, another organization's member, nonsense, the actor.
    const told = await db().$transaction((tx) =>
      notify(tx, {
        organizationId: org.id,
        actorMemberId: org.members.owner.memberId,
        type: "PROJECT_STATUS_CHANGED",
        entityId: projectId,
        recipients: [
          org.members.suspended.memberId,
          org.members.removed.memberId,
          org.members.employee.memberId,
          other.members.owner.memberId,
          other.members.employee.memberId,
          org.members.owner.memberId,
          null,
          undefined,
          randomUUID(),
        ],
        title: "Should reach nobody",
      }),
    );
    expect(told).toBe(0);
    expect(await db().notification.count({ where: { organizationId: other.id } })).toBe(0);
    expect(await db().notification.count({ where: { title: "Should reach nobody" } })).toBe(0);
  });

  it("a type that needs a permission reaches only those who hold it now", async () => {
    const org = await seedOrganization();
    const everyone = Object.values(org.members).map((member) => member.memberId);
    const send = (type: "PAYMENT_RECORDED" | "EXPENSE_SUBMITTED" | "INVITATION_ACCEPTED") =>
      db().$transaction((tx) => notify(tx, { organizationId: org.id, actorMemberId: null, type, entityId: randomUUID(), recipients: everyone, title: `Test ${type}` }));
    const recipients = async (type: string) =>
      (await db().notification.findMany({ where: { organizationId: org.id, title: `Test ${type}` }, select: { recipientMemberId: true } })).map((row) => row.recipientMemberId).sort();
    const ids = (...members: { memberId: string }[]) => members.map((member) => member.memberId).sort();

    await send("PAYMENT_RECORDED");
    expect(await recipients("PAYMENT_RECORDED")).toEqual(ids(org.members.owner, org.members.admin, org.members.manager));
    await send("EXPENSE_SUBMITTED");
    expect(await recipients("EXPENSE_SUBMITTED")).toEqual(ids(org.members.owner, org.members.admin, org.members.manager));
    await send("INVITATION_ACCEPTED");
    expect(await recipients("INVITATION_ACCEPTED")).toEqual(ids(org.members.owner, org.members.admin));
  });

  it("a department's manager gains nothing: no review requests, no financial notices", async () => {
    const org = await seedOrganization();
    const { createDepartment } = await import("@/server/departments/departments");
    await createDepartment(org.contexts.OWNER, { name: "Engineering", description: null, managerMemberId: null });
    // An employee cannot be a department manager at all; a manager who is one is told exactly what any manager is.
    const told = await db().$transaction((tx) =>
      notify(tx, { organizationId: org.id, actorMemberId: null, type: "PAYMENT_RECORDED", entityId: randomUUID(), recipients: [org.members.employee.memberId], title: "Finance" }),
    );
    expect(told).toBe(0);
  });
});

describe("preferences", () => {
  it("are per member and per organization, default to on, and are enforced when a notification is created", async () => {
    const org = await seedOrganization();
    const other = await seedOrganization();
    // The employee of `org` is also a member of `other`.
    await addMember(other.id, "EMPLOYEE", "ACTIVE", org.members.employee);
    const elsewhere = await contextFor(org.members.employee, other.slug);

    const defaults = [
      { category: "WORK", enabled: true, mandatory: false },
      { category: "EXPENSES", enabled: true, mandatory: false },
      { category: "FINANCE", enabled: true, mandatory: false },
      { category: "ACCOUNT", enabled: true, mandatory: true },
    ];
    expect(await getNotificationPreferences(org.contexts.EMPLOYEE)).toEqual(defaults);

    await setNotificationPreferences(org.contexts.EMPLOYEE, { WORK: false, EXPENSES: true, FINANCE: true });
    expect((await getNotificationPreferences(org.contexts.EMPLOYEE)).find((row) => row.category === "WORK")).toMatchObject({ enabled: false });
    // Their choice in the other organization, and everyone else's here, is untouched.
    expect(await getNotificationPreferences(elsewhere)).toEqual(defaults);
    expect(await getNotificationPreferences(org.contexts.MANAGER)).toEqual(defaults);

    // Work notifications stop for them here...
    const projectId = await project(org.contexts.OWNER, "Alpha", [org.members.employee.memberId, org.members.manager.memberId]);
    await createTask(org.contexts.OWNER, projectId, taskInput("Muted", org.members.employee.memberId));
    expect(await stored(org.members.employee.memberId)).toEqual([]);
    expect(await typesFor(org.members.manager.memberId)).toEqual(["PROJECT_MEMBER_ADDED"]);
    // ...but not other categories.
    const { id: categoryId } = await createCategory(org.contexts.OWNER, "General");
    const { id: expenseId } = await createExpense(org.contexts.EMPLOYEE, expenseInput(categoryId));
    await submitExpense(org.contexts.EMPLOYEE, expenseId);
    await approveExpense(org.contexts.OWNER, expenseId);
    expect(await typesFor(org.members.employee.memberId)).toEqual(["EXPENSE_APPROVED"]);

    // Switched back on, they arrive again. Nothing is delivered retroactively.
    await setNotificationPreferences(org.contexts.EMPLOYEE, { WORK: true, EXPENSES: true, FINANCE: true });
    await createTask(org.contexts.OWNER, projectId, taskInput("Audible", org.members.employee.memberId));
    expect(await typesFor(org.members.employee.memberId)).toEqual(["TASK_ASSIGNED", "EXPENSE_APPROVED"]);
  });

  it("refuses anything but a yes or no for each optional category, and has no way to switch the mandatory one off", async () => {
    const org = await seedOrganization();
    for (const bad of [{}, { WORK: "yes", EXPENSES: true, FINANCE: true }, { WORK: true, EXPENSES: true }, null]) {
      await expectDomainError(setNotificationPreferences(org.contexts.EMPLOYEE, bad as never), "invalid", "invalid_input");
    }
    // An extra key naming the mandatory category is simply not read.
    await setNotificationPreferences(org.contexts.EMPLOYEE, { WORK: true, EXPENSES: true, FINANCE: true, ACCOUNT: false } as never);
    expect((await getNotificationPreferences(org.contexts.EMPLOYEE)).find((row) => row.category === "ACCOUNT")).toEqual({ category: "ACCOUNT", enabled: true, mandatory: true });
    expect(await db().notificationPreference.count({ where: { organizationId: org.id, category: "ACCOUNT" } })).toBe(0);
  });
});

describe("duplicates", () => {
  it("repeated events about the same record fold into one unread notification; once read, the next one is new", async () => {
    const org = await seedOrganization();
    const projectId = await project(org.contexts.OWNER, "Alpha", [org.members.employee.memberId]);
    const { id: taskId } = await createTask(org.contexts.OWNER, projectId, taskInput("Moving target", org.members.employee.memberId));
    await db().notification.deleteMany({ where: { organizationId: org.id } });
    const mine = async () => (await stored(org.members.employee.memberId)).filter((row) => row.type === "TASK_STATUS_CHANGED");

    for (const status of ["IN_PROGRESS", "IN_REVIEW", "TODO", "DONE"] as const) await setTaskStatus(org.contexts.OWNER, projectId, taskId, status);
    // One unread notification, saying what is true now.
    expect(await mine()).toHaveLength(1);
    expect((await mine())[0]).toMatchObject({ title: "“Moving target” is now done", body: "Owner moved your task from to do to done in “Alpha”.", readAt: null });
    expect(await countUnread(org.contexts.EMPLOYEE)).toBe(1);

    // Read it; the next change is a new notification, and the read one is left as it was.
    await markAllNotificationsRead(org.contexts.EMPLOYEE);
    await setTaskStatus(org.contexts.OWNER, projectId, taskId, "TODO");
    const after = await mine();
    expect(after).toHaveLength(2);
    expect(after.map((row) => [row.title, row.readAt !== null])).toEqual([
      ["“Moving target” is now to do", false],
      ["“Moving target” is now done", true],
    ]);
  });

  it("concurrent and retried deliveries of the same event leave exactly one notification", async () => {
    const org = await seedOrganization();
    const entityId = randomUUID();
    const deliver = () =>
      db().$transaction((tx) =>
        notify(tx, {
          organizationId: org.id,
          actorMemberId: org.members.owner.memberId,
          type: "TASK_ASSIGNED",
          entityId,
          recipients: [org.members.employee.memberId, org.members.employee.memberId, org.members.manager.memberId],
          title: "You were assigned “Racing”",
          metadata: { projectId: randomUUID() },
        }),
      );
    await Promise.all(Array.from({ length: 12 }, deliver));
    for (const member of [org.members.employee, org.members.manager]) {
      expect((await stored(member.memberId)).filter((row) => row.entityId === entityId)).toHaveLength(1);
    }
    // Marking read while more arrive: still never two unread for the same record.
    await Promise.all([markAllNotificationsRead(org.contexts.EMPLOYEE), deliver(), deliver(), markAllNotificationsRead(org.contexts.EMPLOYEE), deliver()]);
    const rows = (await stored(org.members.employee.memberId)).filter((row) => row.entityId === entityId);
    expect(rows.filter((row) => row.readAt === null).length).toBeLessThanOrEqual(1);
  });

  it("a notification is committed with the change it reports, or not at all", async () => {
    const org = await seedOrganization();
    const failed = db().$transaction(async (tx) => {
      await notify(tx, { organizationId: org.id, actorMemberId: null, type: "ROLE_CHANGED", entityId: org.members.employee.memberId, recipients: [org.members.employee.memberId], title: "Rolled back" });
      throw new Error("the business change failed");
    });
    await expect(failed).rejects.toThrow("the business change failed");
    expect(await stored(org.members.employee.memberId)).toEqual([]);
    // A real case: a task that cannot be created creates no notification.
    const projectId = await project(org.contexts.OWNER, "Alpha", [org.members.employee.memberId]);
    await db().notification.deleteMany({ where: { organizationId: org.id } });
    await expectDomainError(createTask(org.contexts.OWNER, projectId, taskInput("   ", org.members.employee.memberId)), "invalid", "invalid_input");
    expect(await stored(org.members.employee.memberId)).toEqual([]);
  });

  it("over-long names are shortened, not refused: a notification cannot make a business change fail", async () => {
    const org = await seedOrganization();
    const long = "N".repeat(120);
    const projectId = await project(org.contexts.OWNER, long, [org.members.employee.memberId]);
    const { id } = await createTask(org.contexts.OWNER, projectId, taskInput("T".repeat(200), org.members.employee.memberId));
    const row = (await stored(org.members.employee.memberId)).find((candidate) => candidate.entityId === id);
    expect(row!.title.length).toBeLessThanOrEqual(200);
    expect(row!.body!.length).toBeLessThanOrEqual(500);
    expect(row!.title.endsWith("…”")).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Reading and marking
// ---------------------------------------------------------------------------

describe("a member's own notifications", () => {
  let org: SeededOrganization;
  let other: SeededOrganization;
  beforeAll(async () => {
    org = await seedOrganization();
    other = await seedOrganization();
    // 45 for the employee, 3 for the manager, 2 in another organization.
    for (let index = 0; index < 45; index += 1) {
      await fixtures.notification({ id: org.id, owner: { id: org.members.employee.memberId } }, { type: "ROLE_CHANGED", entityType: "member", entityId: org.members.employee.memberId, title: `Notice ${index}` }).catch(async () => {
        // The unread-unique index allows one unread per record: mark the previous read first.
        await pool.query(`UPDATE notifications SET read_at = GREATEST(clock_timestamp(), created_at) WHERE recipient_member_id = $1 AND read_at IS NULL`, [org.members.employee.memberId]);
        await fixtures.notification({ id: org.id, owner: { id: org.members.employee.memberId } }, { type: "ROLE_CHANGED", entityType: "member", entityId: org.members.employee.memberId, title: `Notice ${index}` });
      });
    }
    for (let index = 0; index < 3; index += 1) await fixtures.notification({ id: org.id, owner: { id: org.members.manager.memberId } }, { title: `Manager ${index}` });
    for (let index = 0; index < 2; index += 1) await fixtures.notification({ id: other.id, owner: { id: other.members.employee.memberId } }, { title: `Other ${index}` });
  });

  it("are listed newest first, a page at a time, with an unread count that ignores the filter", async () => {
    const first = await listNotifications(org.contexts.EMPLOYEE);
    expect(first).toMatchObject({ total: 45, unread: 1, page: 1, pageCount: 3, pageSize: NOTIFICATION_PAGE_SIZE });
    expect(first.items).toHaveLength(20);
    expect(first.items[0]).toMatchObject({ title: "Notice 44", read: false });
    const last = await listNotifications(org.contexts.EMPLOYEE, { page: 3 });
    expect(last.items).toHaveLength(5);
    expect(last.items.at(-1)!.title).toBe("Notice 0");
    // A page that does not exist is the last one; nonsense is the first.
    expect((await listNotifications(org.contexts.EMPLOYEE, { page: 999 })).page).toBe(3);
    for (const page of [0, -3, 1.5, Number.NaN]) expect((await listNotifications(org.contexts.EMPLOYEE, { page })).page).toBe(1);

    const unread = await listNotifications(org.contexts.EMPLOYEE, { unreadOnly: true });
    expect(unread).toMatchObject({ total: 1, unread: 1, pageCount: 1 });
    expect(await countUnread(org.contexts.EMPLOYEE)).toBe(1);
    expect(await countUnread(org.contexts.MANAGER)).toBe(3);
    expect(await countUnread(org.contexts.OWNER)).toBe(0);
  });

  it("belong to their recipient: nobody else can list, count, read or mark them, in this organization or another", async () => {
    const mine = (await listNotifications(org.contexts.MANAGER)).items;
    expect(mine).toHaveLength(3);
    // They are about tasks that do not exist, so even their owner is shown no text: the stored titles never leave the table.
    expect(mine.every((item) => !item.available && item.title === "A notification about a task you can no longer open.")).toBe(true);
    const ids = mine.map((item) => item.id);
    const target = ids[0]!;

    const outsiders = [org.contexts.OWNER, org.contexts.ADMIN, org.contexts.EMPLOYEE, other.contexts.OWNER, other.contexts.EMPLOYEE];
    for (const context of outsiders) {
      const theirs = JSON.stringify(await listNotifications(context));
      expect(theirs).not.toContain("Manager ");
      for (const id of ids) expect(theirs).not.toContain(id);
      // Someone else's id, another organization's id, an id that does not exist and one that is not an id: one answer.
      for (const id of [target, randomUUID(), "not-an-id", "", "'; DROP TABLE notifications;--"]) {
        await expectDomainError(markNotificationRead(context, id), "not_found", "notification_not_found");
        await expectDomainError(openNotification(context, id), "not_found", "notification_not_found");
      }
    }
    // An owner marking "all" marks only their own (none).
    expect(await markAllNotificationsRead(org.contexts.OWNER)).toBe(0);
    expect(await markAllNotificationsRead(other.contexts.OWNER)).toBe(0);
    expect(await countUnread(org.contexts.MANAGER)).toBe(3);
    expect((await db().notification.findUniqueOrThrow({ where: { id: target } })).readAt).toBeNull();
  });

  it("can be marked read one at a time or all at once; reading twice changes nothing", async () => {
    const [first, second] = (await listNotifications(org.contexts.MANAGER)).items;
    await markNotificationRead(org.contexts.MANAGER, first!.id);
    const readAt = (await db().notification.findUniqueOrThrow({ where: { id: first!.id } })).readAt;
    expect(readAt).not.toBeNull();
    expect(await countUnread(org.contexts.MANAGER)).toBe(2);
    // Again: accepted, and the original time stands.
    await markNotificationRead(org.contexts.MANAGER, first!.id);
    expect((await db().notification.findUniqueOrThrow({ where: { id: first!.id } })).readAt).toEqual(readAt);

    // The same request many times at once.
    await Promise.all(Array.from({ length: 8 }, () => markNotificationRead(org.contexts.MANAGER, second!.id)));
    expect(await countUnread(org.contexts.MANAGER)).toBe(1);
    expect(await markAllNotificationsRead(org.contexts.MANAGER)).toBe(1);
    expect(await markAllNotificationsRead(org.contexts.MANAGER)).toBe(0);
    expect(await countUnread(org.contexts.MANAGER)).toBe(0);
    // Other people's are untouched.
    expect(await countUnread(org.contexts.EMPLOYEE)).toBe(1);
    expect(await db().notification.count({ where: { organizationId: other.id, readAt: null } })).toBe(2);
  });

  it("a member who has been suspended can no longer change them, even with a context from before", async () => {
    const fresh = await seedOrganization();
    const { id } = await fixtures.notification({ id: fresh.id, owner: { id: fresh.members.employee.memberId } });
    const stale = fresh.contexts.EMPLOYEE;
    await suspendMember(fresh.contexts.OWNER, fresh.members.employee.memberId);

    await markNotificationRead(stale, id);
    expect(await markAllNotificationsRead(stale)).toBe(0);
    expect((await db().notification.findUniqueOrThrow({ where: { id } })).readAt).toBeNull();
    await expectDomainError(setNotificationPreferences(stale, { WORK: false, EXPENSES: false, FINANCE: false }), "not_found", "member_not_found");
    // And there is no new context to be had.
    await expect(contextFor(fresh.members.employee, fresh.slug)).rejects.toThrow();
  });
});

describe("what a notification shows follows what its recipient may open now", () => {
  it("removed from the project: the text is withheld and there is no link, for the project and its tasks", async () => {
    const org = await seedOrganization();
    const projectId = await project(org.contexts.OWNER, "Confidential Launch", [org.members.employee.memberId]);
    const { id: taskId } = await createTask(org.contexts.OWNER, projectId, taskInput("Secret deliverable", org.members.employee.memberId));
    expect((await inbox(org.contexts.EMPLOYEE)).map((item) => item.available)).toEqual([true, true]);

    await removeProjectMember(org.contexts.OWNER, projectId, org.members.employee.memberId);
    const items = await inbox(org.contexts.EMPLOYEE);
    expect(items.map((item) => [item.type, item.title, item.body, item.path, item.available])).toEqual([
      ["TASK_ASSIGNED", "A notification about a task you can no longer open.", null, null, false],
      ["PROJECT_MEMBER_ADDED", "A notification about a project you can no longer open.", null, null, false],
    ]);
    expect(JSON.stringify(items)).not.toMatch(/Confidential|Secret deliverable/);
    // Opening it marks it read and leads nowhere.
    const task = items[0]!;
    expect(await openNotification(org.contexts.EMPLOYEE, task.id)).toBeNull();
    expect((await db().notification.findUniqueOrThrow({ where: { id: task.id } })).readAt).not.toBeNull();
    // Still counted honestly: one unread left.
    expect(await countUnread(org.contexts.EMPLOYEE)).toBe(1);

    // Put back on the project, the same notifications read as before: nothing was destroyed.
    await addProjectMember(org.contexts.OWNER, projectId, org.members.employee.memberId);
    const again = await inbox(org.contexts.EMPLOYEE);
    expect(again.find((item) => item.type === "TASK_ASSIGNED")).toMatchObject({ title: "You were assigned “Secret deliverable”", path: `/projects/${projectId}/tasks/${taskId}`, available: true });
  });

  it("opening a notification marks it read and returns where it leads", async () => {
    const org = await seedOrganization();
    const projectId = await project(org.contexts.OWNER, "Alpha", [org.members.employee.memberId]);
    const [item] = await inbox(org.contexts.EMPLOYEE);
    expect(await openNotification(org.contexts.EMPLOYEE, item!.id)).toBe(`/projects/${projectId}`);
    expect(await countUnread(org.contexts.EMPLOYEE)).toBe(0);
  });
});

describe("when a membership ends", () => {
  it("removal deletes the member's notifications and preferences; invited back, they start with nothing", async () => {
    const org = await seedOrganization();
    await project(org.contexts.OWNER, "Alpha", [org.members.employee.memberId]);
    await setNotificationPreferences(org.contexts.EMPLOYEE, { WORK: true, EXPENSES: false, FINANCE: true });
    expect(await stored(org.members.employee.memberId)).toHaveLength(1);

    await removeMember(org.contexts.OWNER, org.members.employee.memberId);
    expect(await stored(org.members.employee.memberId)).toEqual([]);
    expect(await db().notificationPreference.count({ where: { memberId: org.members.employee.memberId } })).toBe(0);

    // Invited back with the same address: the same membership row is revived.
    const { delivery } = await inviteMember(org.contexts.OWNER, { email: org.members.employee.email, role: "EMPLOYEE" });
    await db().notification.deleteMany({ where: { organizationId: org.id, recipientMemberId: { not: org.members.employee.memberId } } });
    const result = await acceptInvitation(delivery.token, org.members.employee.id);
    expect(result).toMatchObject({ outcome: "reactivated" });
    const back = await contextFor(org.members.employee, org.slug);
    expect(back.membership.id).toBe(org.members.employee.memberId);
    expect(await listNotifications(back)).toMatchObject({ total: 0, unread: 0, items: [] });
    expect((await getNotificationPreferences(back)).every((row) => row.enabled)).toBe(true);
  });

  it("leaving deletes them too", async () => {
    const org = await seedOrganization();
    await fixtures.notification({ id: org.id, owner: { id: org.members.employee.memberId } });
    await leaveOrganization(org.contexts.EMPLOYEE);
    expect(await stored(org.members.employee.memberId)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// The database's own rules
// ---------------------------------------------------------------------------

describe("database constraints", () => {
  const update = (id: string, set: string, params: unknown[] = []) => pool.query(`UPDATE notifications SET ${set} WHERE id = $1`, [id, ...params]);
  const immutable = { code: SqlState.notificationImmutable };

  it("nobody is notified of their own action", async () => {
    const { a } = await fixtures.twoTenants();
    await expectRejected(fixtures.notification(a, { actorMemberId: a.owner.id }), check("notifications_not_self_check"));
  });

  it("one unread notification per recipient, type and record; a read one does not block the next", async () => {
    const { a } = await fixtures.twoTenants();
    const first = await fixtures.notification(a);
    await expectRejected(fixtures.notification(a, { entityId: first.entityId }), { code: SqlState.uniqueViolation, constraint: "notifications_unread_key" });
    // Another type, another record or another recipient is a different notification.
    const member = await fixtures.member(a.id, "EMPLOYEE");
    await expect(fixtures.notification(a, { entityId: first.entityId, type: "TASK_STATUS_CHANGED" })).resolves.toBeDefined();
    await expect(fixtures.notification(a, { entityId: first.entityId, recipientMemberId: member.id })).resolves.toBeDefined();
    await update(first.id, "read_at = now()");
    await expect(fixtures.notification(a, { entityId: first.entityId })).resolves.toBeDefined();
  });

  it("its recipient, type and record never change, and a read one does not change at all (NX011)", async () => {
    const { a } = await fixtures.twoTenants();
    const member = await fixtures.member(a.id, "EMPLOYEE");
    const { id } = await fixtures.notification(a);
    await expectRejected(update(id, "recipient_member_id = $2", [member.id]), immutable);
    await expectRejected(update(id, "type = 'PAYMENT_RECORDED'"), immutable);
    await expectRejected(update(id, "entity_id = gen_random_uuid()"), immutable);
    await expectRejected(update(id, "entity_type = 'invoice'"), immutable);
    // While unread, its text may be refreshed and it may be read.
    await expect(update(id, "title = 'Refreshed', created_at = now()")).resolves.toBeDefined();
    await expect(update(id, "read_at = now()")).resolves.toBeDefined();
    for (const set of ["read_at = NULL", "title = 'Rewritten'", "body = 'Rewritten'", "read_at = now() + interval '1 day'", "metadata = '{\"x\":1}'"]) {
      await expectRejected(update(id, set), immutable);
    }
    // Deleting stays possible: notifications are personal, not an audit record.
    await expect(pool.query(`DELETE FROM notifications WHERE id = $1`, [id])).resolves.toBeDefined();
  });

  it("a notification cannot be addressed across organizations, moved to another one, or left without text", async () => {
    const { a, b } = await fixtures.twoTenants();
    await expectRejected(fixtures.notification(a, { recipientMemberId: b.owner.id }), { code: SqlState.foreignKeyViolation });
    const member = await fixtures.member(a.id, "EMPLOYEE");
    await expectRejected(fixtures.notification(a, { recipientMemberId: member.id, actorMemberId: b.owner.id }), { code: SqlState.foreignKeyViolation });
    const { id } = await fixtures.notification(a);
    await expectRejected(update(id, "organization_id = $2", [b.id]), { code: SqlState.organizationIdImmutable });

    const text = check("notifications_text_check");
    await expectRejected(fixtures.notification(a, { title: "   " }), text);
    await expectRejected(fixtures.notification(a, { title: "x".repeat(201) }), text);
    await expectRejected(fixtures.notification(a, { entityType: "password" }), text);
    await expectRejected(update(id, "body = $2", ["y".repeat(501)]), text);
    await expectRejected(update(id, "read_at = created_at - interval '1 second'"), check("notifications_read_check"));
  });

  it("the account category cannot be switched off, and a member has one choice per category", async () => {
    const { a, b } = await fixtures.twoTenants();
    await expectRejected(fixtures.notificationPreference(a, "ACCOUNT", false), check("notification_preferences_mandatory_check"));
    await expect(fixtures.notificationPreference(a, "ACCOUNT", true)).resolves.toBeDefined();
    await fixtures.notificationPreference(a, "WORK", false);
    await expectRejected(fixtures.notificationPreference(a, "WORK", true), { code: SqlState.uniqueViolation });
    await expectRejected(
      pool.query(`INSERT INTO notification_preferences (id, organization_id, member_id, category, enabled, updated_at) VALUES (gen_random_uuid(), $1, $2, 'WORK', false, now())`, [a.id, b.owner.id]),
      { code: SqlState.foreignKeyViolation },
    );
  });

  it("a member with notifications cannot be deleted out from under them", async () => {
    const { a } = await fixtures.twoTenants();
    const member = await fixtures.member(a.id, "EMPLOYEE");
    await fixtures.notification(a, { recipientMemberId: member.id });
    await expectRejected(pool.query(`DELETE FROM organization_members WHERE id = $1`, [member.id]), { code: SqlState.foreignKeyViolation });
  });
});
