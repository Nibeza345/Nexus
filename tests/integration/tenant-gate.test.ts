import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { PrismaClient } from "@/generated/prisma/client";
import { getServerEnv } from "@/lib/env";
import { db } from "@/server/db/client";
import { createDepartment, deleteDepartment, setDepartmentArchived } from "@/server/departments/departments";
import { createClient } from "@/server/finance/clients";
import { createCategory, createExpense } from "@/server/finance/expenses";
import { createInvoice } from "@/server/finance/invoices";
import { deleteOrganization } from "@/server/organizations/organizations";
import { addProjectMember, createProject, removeProjectMember, setProjectArchived } from "@/server/projects/projects";
import { createTask } from "@/server/projects/tasks";
import { ROLES } from "@/server/rbac/roles";
import { tenantGate } from "@/server/tenant/gate";

import { createTestAuth, createTestPrisma, registerVerifiedUser, type TestAuth } from "./support/auth-harness";
import { addMember, contextFor, createOrg, createUser, type TestUser } from "./support/tenancy";

/**
 * The check the proxy runs before rendering, against a real database and
 * real sessions. It decides the HTTP status of organization pages, so its
 * answers must be exactly those of `requireTenant`.
 *
 * Sessions are created through the real sign-up, verification and sign-in
 * flow, by a harness given the same secret, URL and database as the
 * application's own auth instance, which is the one the gate uses.
 */

let prisma: PrismaClient;
let harness: TestAuth;

beforeAll(() => {
  prisma = createTestPrisma();
  const env = getServerEnv();
  harness = createTestAuth(prisma, { secret: env.AUTH_SECRET, appUrl: env.APP_URL });
});
afterAll(async () => {
  await prisma.$disconnect();
  await db().$disconnect();
});

/** A real signed-in user: the request headers their browser would send, and their account. */
async function signedIn(): Promise<{ headers: Headers; user: TestUser; cookie: string }> {
  const { client, email } = await registerVerifiedUser(harness);
  const user = await db().user.findUniqueOrThrow({ where: { email }, select: { id: true, email: true, name: true } });
  return { headers: new Headers({ cookie: client.cookieHeader }), user, cookie: client.cookieHeader };
}

describe("a signed-in member", () => {
  it.each(ROLES)("is let through as %s", async (role) => {
    const { headers, user } = await signedIn();
    const org = await createOrg(await createUser());
    await addMember(org.id, role, "ACTIVE", user);

    expect(await tenantGate(headers, org.slug)).toBe("member");
  });

  it("is let through to their own organization only", async () => {
    const { headers, user } = await signedIn();
    const [mine, theirs] = await Promise.all([createOrg(user), createOrg(await createUser())]);

    expect(await tenantGate(headers, mine.slug)).toBe("member");
    expect(await tenantGate(headers, theirs.slug)).toBe("not_found");
  });
});

describe("everything a signed-in user may not see gets one answer", () => {
  it("not a member, no such organization, deleted, suspended, removed, reserved and malformed names", async () => {
    const { headers, user } = await signedIn();
    const owner = await createUser();
    const [foreign, suspendedIn, removedFrom, deleted] = await Promise.all([
      createOrg(owner),
      createOrg(await createUser()),
      createOrg(await createUser()),
      createOrg(await createUser()),
    ]);
    await addMember(suspendedIn.id, "ADMIN", "SUSPENDED", user);
    await addMember(removedFrom.id, "ADMIN", "REMOVED", user);
    await addMember(deleted.id, "ADMIN", "ACTIVE", user);
    await deleteOrganization(await contextFor(deleted.owner, deleted.slug), deleted.slug);

    const refused = [
      foreign.slug,
      suspendedIn.slug,
      removedFrom.slug,
      deleted.slug,
      "no-such-organization",
      foreign.slug.toUpperCase(),
      `${foreign.slug}/members`,
      foreign.id, // an id is not an address
      "account",
      "organizations",
      "api",
      "",
      "a",
      "Has Spaces",
      "__proto__",
      "'; DROP TABLE organizations;--",
      "%",
    ];
    for (const slug of refused) {
      expect(await tenantGate(headers, slug), JSON.stringify(slug)).toBe("not_found");
    }
  });

  it("follows the membership as it is now: suspended, reactivated, removed", async () => {
    const { headers, user } = await signedIn();
    const org = await createOrg(await createUser());
    const member = await addMember(org.id, "EMPLOYEE", "ACTIVE", user);
    const set = (status: "ACTIVE" | "SUSPENDED" | "REMOVED") =>
      db().organizationMember.update({ where: { id: member.memberId }, data: { status } });

    expect(await tenantGate(headers, org.slug)).toBe("member");
    await set("SUSPENDED");
    expect(await tenantGate(headers, org.slug)).toBe("not_found");
    await set("ACTIVE");
    expect(await tenantGate(headers, org.slug)).toBe("member");
    await set("REMOVED");
    expect(await tenantGate(headers, org.slug)).toBe("not_found");
  });
});

describe("without a valid session, nothing about organizations is revealed", () => {
  it("no cookie, a made-up cookie, a tampered signature and a revoked session are all signed out", async () => {
    const { cookie, user } = await signedIn();
    const org = await createOrg(user);
    const [name, value] = cookie.split("=") as [string, string];
    const tampered = `${name}=${value.slice(0, -4)}AAAA`;
    const otherToken = `${name}=${"x".repeat(32)}.${value.split(".")[1] ?? ""}`;

    const attempts: [string, Headers][] = [
      ["no cookie", new Headers()],
      ["made-up cookie", new Headers({ cookie: `${name}=not-a-session` })],
      ["tampered signature", new Headers({ cookie: tampered })],
      ["another token with this signature", new Headers({ cookie: otherToken })],
    ];
    for (const [label, headers] of attempts) {
      // Same answer for an organization that exists and one that does not.
      expect(await tenantGate(headers, org.slug), label).toBe("signed_out");
      expect(await tenantGate(headers, "no-such-organization"), label).toBe("signed_out");
      expect(await tenantGate(headers, "Not A Slug"), label).toBe("signed_out");
    }

    // The genuine cookie works, until the session is revoked.
    const genuine = new Headers({ cookie });
    expect(await tenantGate(genuine, org.slug)).toBe("member");
    await db().session.deleteMany({ where: { userId: user.id } });
    expect(await tenantGate(genuine, org.slug)).toBe("signed_out");
  });

  it("headers a client can set do not stand in for a session or a membership", async () => {
    const { user } = await signedIn();
    const org = await createOrg(user);
    const forged = new Headers({
      "x-user-id": user.id,
      "x-organization-id": org.id,
      "x-role": "OWNER",
      authorization: `Bearer ${user.id}`,
      "x-nexus-client-ip": "127.0.0.1",
    });

    expect(await tenantGate(forged, org.slug)).toBe("signed_out");
  });
});

describe("projects and tasks named in the path", () => {
  const project = (lead: string) => ({
    name: "Gate Project",
    description: null,
    status: "ACTIVE" as const,
    startDate: "2026-12-01",
    dueDate: null,
    leadMemberId: lead,
  });
  const task = { title: "Gate task", description: null, priority: "MEDIUM" as const, dueDate: null, assigneeMemberId: null };

  /** An organization with an owner, a project, a task in it, and a signed-in employee who is not on the project. */
  async function setup() {
    const viewer = await signedIn();
    const owner = await createUser("Owner");
    const org = await createOrg(owner);
    const ownerContext = await contextFor(owner, org.slug);
    const member = await addMember(org.id, "EMPLOYEE", "ACTIVE", viewer.user);
    const { id: projectId } = await createProject(ownerContext, project(org.owner.memberId));
    const { id: taskId } = await createTask(ownerContext, projectId, task);
    const gate = (...rest: string[]) => tenantGate(viewer.headers, org.slug, rest);
    return { viewer, org, ownerContext, member, projectId, taskId, gate };
  }

  it("a member who is not on a project gets not-found for it and everything beneath it", async () => {
    const s = await setup();

    const paths = [
      ["projects", s.projectId],
      ["projects", s.projectId, "edit"],
      ["projects", s.projectId, "tasks", s.taskId],
      ["projects", s.projectId, "anything", "else"],
    ];
    for (const rest of paths) expect(await s.gate(...rest), rest.join("/")).toBe("not_found");
    // The organization's own pages are still theirs.
    for (const rest of [[], ["projects"], ["projects", "new"], ["tasks"], ["members"], ["settings"]]) {
      expect(await s.gate(...rest), rest.join("/")).toBe("member");
    }
  });

  it("a project that does not exist, is malformed, or belongs to another organization gets the same answer", async () => {
    const s = await setup();
    const other = await setup();
    // Put the viewer on their own organization's project, so only the id decides.
    await addProjectMember(s.ownerContext, s.projectId, s.member.memberId);
    expect(await s.gate("projects", s.projectId)).toBe("member");

    const refused = [
      randomUUID(),
      other.projectId, // exists, in another organization
      "not-a-project",
      s.projectId.toUpperCase().replace(/.$/, "0"),
      "",
      "'; DROP TABLE projects;--",
      "../settings",
    ];
    for (const id of refused) {
      expect(await s.gate("projects", id), JSON.stringify(id)).toBe("not_found");
      expect(await s.gate("projects", id, "tasks", s.taskId), JSON.stringify(id)).toBe("not_found");
    }
  });

  it("follows project membership as it is now, and lets owners and admins through to every project", async () => {
    const s = await setup();
    expect(await s.gate("projects", s.projectId)).toBe("not_found");

    await addProjectMember(s.ownerContext, s.projectId, s.member.memberId);
    expect(await s.gate("projects", s.projectId)).toBe("member");
    expect(await s.gate("projects", s.projectId, "tasks", s.taskId)).toBe("member");
    // Archived projects stay readable to those on them.
    await setProjectArchived(s.ownerContext, s.projectId, true);
    expect(await s.gate("projects", s.projectId)).toBe("member");
    await setProjectArchived(s.ownerContext, s.projectId, false);

    await removeProjectMember(s.ownerContext, s.projectId, s.member.memberId);
    expect(await s.gate("projects", s.projectId)).toBe("not_found");

    // The same person as an admin sees it without being on it.
    await db().organizationMember.update({ where: { id: s.member.memberId }, data: { role: "ADMIN" } });
    expect(await s.gate("projects", s.projectId)).toBe("member");
  });

  it("a task is only found through its own project", async () => {
    const s = await setup();
    await addProjectMember(s.ownerContext, s.projectId, s.member.memberId);
    const { id: otherProject } = await createProject(s.ownerContext, project(s.org.owner.memberId));
    await addProjectMember(s.ownerContext, otherProject, s.member.memberId);
    const { id: otherTask } = await createTask(s.ownerContext, otherProject, task);
    const foreign = await setup();

    expect(await s.gate("projects", s.projectId, "tasks", s.taskId)).toBe("member");
    for (const taskId of [otherTask, foreign.taskId, randomUUID(), "not-a-task", ""]) {
      expect(await s.gate("projects", s.projectId, "tasks", taskId), JSON.stringify(taskId)).toBe("not_found");
    }
    // "tasks" with no id is a path no route matches; the router answers that.
    expect(await s.gate("projects", s.projectId, "tasks")).toBe("member");
  });

  it("without a session the answer is signed-out whatever project the path names", async () => {
    const s = await setup();
    const anonymous = new Headers();

    expect(await tenantGate(anonymous, s.org.slug, ["projects", s.projectId])).toBe("signed_out");
    expect(await tenantGate(anonymous, s.org.slug, ["projects", randomUUID()])).toBe("signed_out");
    expect(await tenantGate(anonymous, "no-such-organization", ["projects", s.projectId])).toBe("signed_out");
  });

  it("a member suspended from the organization loses the project with it", async () => {
    const s = await setup();
    await addProjectMember(s.ownerContext, s.projectId, s.member.memberId);
    await db().organizationMember.update({ where: { id: s.member.memberId }, data: { status: "SUSPENDED" } });

    expect(await s.gate("projects", s.projectId)).toBe("not_found");
    expect(await s.gate()).toBe("not_found");
  });
});
describe("departments and employees named in the path", () => {
  async function setup() {
    const viewer = await signedIn();
    const owner = await createUser("Owner");
    const org = await createOrg(owner);
    const ownerContext = await contextFor(owner, org.slug);
    const member = await addMember(org.id, "EMPLOYEE", "ACTIVE", viewer.user);
    const { id: departmentId } = await createDepartment(ownerContext, { name: "Gate Department", description: null, managerMemberId: null });
    const gate = (...rest: string[]) => tenantGate(viewer.headers, org.slug, rest);
    return { viewer, org, ownerContext, member, departmentId, gate };
  }

  it("a department of the organization is found by every member; anything else is not", async () => {
    const s = await setup();
    const other = await setup();

    expect(await s.gate("departments")).toBe("member");
    expect(await s.gate("departments", s.departmentId)).toBe("member");
    for (const id of [other.departmentId, randomUUID(), "not-a-department", "", "'; DROP TABLE departments;--", s.org.id]) {
      expect(await s.gate("departments", id), JSON.stringify(id)).toBe("not_found");
    }
    // Archived departments stay readable; deleted ones are gone.
    await setDepartmentArchived(s.ownerContext, s.departmentId, true);
    expect(await s.gate("departments", s.departmentId)).toBe("member");
    await deleteDepartment(s.ownerContext, s.departmentId);
    expect(await s.gate("departments", s.departmentId)).toBe("not_found");
  });

  it("an employee page exists for members the viewer may see, in this organization only", async () => {
    const s = await setup();
    const other = await setup();
    const suspended = await addMember(s.org.id, "EMPLOYEE", "SUSPENDED");
    const removed = await addMember(s.org.id, "EMPLOYEE", "REMOVED");

    expect(await s.gate("employees")).toBe("member");
    expect(await s.gate("employees", s.member.memberId)).toBe("member");
    expect(await s.gate("employees", s.org.owner.memberId)).toBe("member");
    for (const id of [other.member.memberId, other.org.owner.memberId, randomUUID(), "me", s.viewer.user.id, suspended.memberId, removed.memberId]) {
      expect(await s.gate("employees", id), id).toBe("not_found");
    }
    // The same viewer as an admin may see inactive members.
    await db().organizationMember.update({ where: { id: s.member.memberId }, data: { role: "ADMIN" } });
    expect(await s.gate("employees", suspended.memberId)).toBe("member");
    expect(await s.gate("employees", removed.memberId)).toBe("member");
    expect(await s.gate("employees", other.member.memberId)).toBe("not_found");
  });

  it("once suspended or removed, the viewer loses the directory and the departments with the organization", async () => {
    const s = await setup();
    for (const status of ["SUSPENDED", "REMOVED"] as const) {
      await db().organizationMember.update({ where: { id: s.member.memberId }, data: { status } });
      for (const rest of [["employees"], ["employees", s.org.owner.memberId], ["departments"], ["departments", s.departmentId]]) {
        expect(await s.gate(...rest), `${status} ${rest.join("/")}`).toBe("not_found");
      }
    }
  });

  it("signed out, every one of these paths leads to sign-in", async () => {
    const s = await setup();
    const anonymous = new Headers();
    for (const rest of [["employees", s.member.memberId], ["employees", randomUUID()], ["departments", s.departmentId], ["departments", randomUUID()]]) {
      expect(await tenantGate(anonymous, s.org.slug, rest)).toBe("signed_out");
    }
  });
});
describe("finance records named in the path", () => {
  async function setup(role: (typeof ROLES)[number] = "EMPLOYEE") {
    const viewer = await signedIn();
    const owner = await createUser("Owner");
    const org = await createOrg(owner);
    const ownerContext = await contextFor(owner, org.slug);
    const member = await addMember(org.id, role, "ACTIVE", viewer.user);
    const viewerContext = await contextFor(viewer.user, org.slug);

    const { id: clientId } = await createClient(ownerContext, {
      name: "Gate Client",
      companyName: null,
      email: null,
      phone: null,
      billingAddress: null,
      notes: null,
    });
    const { id: invoiceId } = await createInvoice(ownerContext, {
      clientId,
      issueDate: "2026-03-01",
      dueDate: "2026-03-31",
      discount: null,
      taxRate: null,
      notes: null,
      items: [{ description: "Work", quantity: "1", unitPrice: "100" }],
    });
    const { id: categoryId } = await createCategory(ownerContext, "Gate Category");
    const expense = { title: "Taxi", description: null, vendor: null, receiptReference: null, amount: "12", categoryId, expenseDate: "2026-03-02" };
    const { id: ownersExpenseId } = await createExpense(ownerContext, expense);
    const { id: ownExpenseId } = await createExpense(viewerContext, expense);
    const gate = (...rest: string[]) => tenantGate(viewer.headers, org.slug, ["finance", ...rest]);
    return { viewer, org, member, clientId, invoiceId, ownersExpenseId, ownExpenseId, gate };
  }

  it("a manager is let through to the organization's clients and invoices, including the print view, and to nobody else's", async () => {
    const s = await setup("MANAGER");
    const other = await setup("MANAGER");

    expect(await s.gate()).toBe("member");
    expect(await s.gate("clients", s.clientId)).toBe("member");
    expect(await s.gate("invoices", s.invoiceId)).toBe("member");
    expect(await s.gate("invoices", s.invoiceId, "print")).toBe("member");
    expect(await s.gate("invoices", s.invoiceId, "edit")).toBe("member");
    expect(await s.gate("expenses", s.ownersExpenseId)).toBe("member");
    // The pages that are not records.
    for (const rest of [["invoices", "new"], ["expenses", "new"], ["expenses", "categories"], ["clients"], ["invoices"], ["expenses"]]) {
      expect(await s.gate(...rest), rest.join("/")).toBe("member");
    }

    for (const id of [randomUUID(), "not-an-id", "'; DROP TABLE invoices;--", s.org.id]) {
      expect(await s.gate("clients", id), id).toBe("not_found");
      expect(await s.gate("invoices", id), id).toBe("not_found");
      expect(await s.gate("invoices", id, "print"), id).toBe("not_found");
      expect(await s.gate("expenses", id), id).toBe("not_found");
    }
    // Another organization's records, asked for through this one.
    expect(await s.gate("clients", other.clientId)).toBe("not_found");
    expect(await s.gate("invoices", other.invoiceId)).toBe("not_found");
    expect(await s.gate("invoices", other.invoiceId, "print")).toBe("not_found");
    expect(await s.gate("expenses", other.ownersExpenseId)).toBe("not_found");
    expect(await s.gate("expenses", other.ownExpenseId)).toBe("not_found");
    // An id of the wrong kind is not found either.
    expect(await s.gate("clients", s.invoiceId)).toBe("not_found");
    expect(await s.gate("invoices", s.clientId)).toBe("not_found");
  });

  it("an employee gets not-found for every client and invoice, and for expenses that are not their own", async () => {
    const s = await setup("EMPLOYEE");

    expect(await s.gate("clients", s.clientId)).toBe("not_found");
    expect(await s.gate("invoices", s.invoiceId)).toBe("not_found");
    expect(await s.gate("invoices", s.invoiceId, "print")).toBe("not_found");
    expect(await s.gate("expenses", s.ownersExpenseId)).toBe("not_found");
    expect(await s.gate("expenses", s.ownExpenseId)).toBe("member");

    // The answer follows the role as stored now, in both directions.
    await db().organizationMember.update({ where: { id: s.member.memberId }, data: { role: "MANAGER" } });
    expect(await s.gate("invoices", s.invoiceId, "print")).toBe("member");
    expect(await s.gate("expenses", s.ownersExpenseId)).toBe("member");
    await db().organizationMember.update({ where: { id: s.member.memberId }, data: { role: "EMPLOYEE" } });
    expect(await s.gate("invoices", s.invoiceId, "print")).toBe("not_found");
  });

  it("once suspended or removed, the viewer loses every finance page, their own expense included", async () => {
    const s = await setup("ADMIN");
    for (const status of ["SUSPENDED", "REMOVED"] as const) {
      await db().organizationMember.update({ where: { id: s.member.memberId }, data: { status } });
      for (const rest of [[], ["clients", s.clientId], ["invoices", s.invoiceId], ["invoices", s.invoiceId, "print"], ["expenses", s.ownExpenseId], ["expenses"]]) {
        expect(await s.gate(...rest), `${status} ${rest.join("/")}`).toBe("not_found");
      }
    }
  });

  it("signed out, every one of these paths leads to sign-in", async () => {
    const s = await setup("OWNER");
    const anonymous = new Headers();
    for (const rest of [["clients", s.clientId], ["invoices", s.invoiceId, "print"], ["invoices", randomUUID()], ["expenses", s.ownExpenseId]]) {
      expect(await tenantGate(anonymous, s.org.slug, ["finance", ...rest])).toBe("signed_out");
    }
  });
});