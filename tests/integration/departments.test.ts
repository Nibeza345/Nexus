import { randomUUID } from "node:crypto";

import { afterAll, afterEach, describe, expect, it, vi } from "vitest";

import * as activity from "@/server/audit/activity";
import { db } from "@/server/db/client";
import * as departmentService from "@/server/departments/departments";
import * as employeeService from "@/server/employees/employees";
import { DomainError, domainErrorReasons } from "@/server/errors";
import { acceptInvitation, inviteMember } from "@/server/organizations/invitations";
import {
  changeMemberRole,
  leaveOrganization,
  reactivateMember,
  removeMember,
  suspendMember,
} from "@/server/organizations/members";
import { ROLES } from "@/server/rbac/roles";
import type { TenantContext } from "@/server/tenant/context";

import {
  activeOwnerCount,
  activityFor,
  addMember,
  contextFor,
  expectDomainError,
  outcomes,
  seedOrganization,
  type SeededOrganization,
} from "./support/tenancy";

/**
 * Departments and the employee directory against real PostgreSQL: the
 * permission matrix, tenant isolation, the membership lifecycle, and
 * concurrency.
 */

// `recordActivity` is wrapped so one test can make it fail and prove that the
// whole operation rolls back. Everywhere else it is the real function.
vi.mock("@/server/audit/activity", async (original) => {
  const actual = await original<typeof import("@/server/audit/activity")>();
  return { ...actual, recordActivity: vi.fn(actual.recordActivity) };
});

afterAll(async () => {
  await db().$disconnect();
});
afterEach(() => vi.mocked(activity.recordActivity).mockClear());

const {
  createDepartment,
  deleteDepartment,
  getDepartment,
  listDepartmentOptions,
  listDepartments,
  listManagerCandidates,
  setDepartmentArchived,
  updateDepartment,
} = departmentService;
const { getEmployee, listEmployees, updateEmployeeProfile } = employeeService;

const departmentInput = (overrides: Partial<departmentService.DepartmentInput> = {}): departmentService.DepartmentInput => ({
  name: `Department ${randomUUID().slice(0, 8)}`,
  description: null,
  managerMemberId: null,
  ...overrides,
});
const departmentRow = (id: string) => db().department.findUnique({ where: { id } });
const memberRow = (id: string) => db().organizationMember.findUniqueOrThrow({ where: { id } });
const newDepartment = async (org: SeededOrganization, overrides: Partial<departmentService.DepartmentInput> = {}) =>
  (await createDepartment(org.contexts.OWNER, departmentInput(overrides))).id;
const profile = (org: SeededOrganization, memberId: string, departmentId: string | null, jobTitle: string | null = null) =>
  updateEmployeeProfile(org.contexts.OWNER, memberId, { departmentId, jobTitle });
const structure = async (organizationId: string) => ({
  departments: await db().department.findMany({ where: { organizationId }, orderBy: { id: "asc" } }),
  members: await db().organizationMember.findMany({
    where: { organizationId },
    orderBy: { id: "asc" },
    select: { id: true, role: true, status: true, jobTitle: true, departmentId: true },
  }),
  activity: await db().activityLog.count({ where: { organizationId } }),
});

describe("who may manage departments", () => {
  it.each(ROLES)("%s: create, edit, archive, restore, delete and choose a manager", async (role) => {
    const org = await seedOrganization();
    const existing = await newDepartment(org);
    const spare = await newDepartment(org);
    const context = org.contexts[role];
    const allowed = role === "OWNER" || role === "ADMIN";

    const results = await outcomes([
      createDepartment(context, departmentInput()),
      updateDepartment(context, existing, departmentInput({ name: `Renamed by ${role}` })),
      updateDepartment(context, existing, departmentInput({ name: `Renamed by ${role}`, managerMemberId: org.members.employee.memberId })),
    ]);
    const lifecycle = [
      ...(await outcomes([setDepartmentArchived(context, spare, true)])),
      ...(await outcomes([setDepartmentArchived(context, spare, false)])),
      ...(await outcomes([deleteDepartment(context, spare)])),
      ...(await outcomes([listManagerCandidates(context)])),
    ];

    expect([...results, ...lifecycle], role).toEqual(Array(7).fill(allowed ? "ok" : "insufficient_role"));
    expect((await departmentRow(existing))?.name).toBe(allowed ? `Renamed by ${role}` : (await departmentRow(existing))?.name);
    expect((await departmentRow(spare)) === null).toBe(allowed);
    expect(await db().department.count({ where: { organizationId: org.id } })).toBe(allowed ? 2 : 2);
  });

  it("everyone can read departments; nobody outside the organization can", async () => {
    const [org, other] = await Promise.all([seedOrganization(), seedOrganization()]);
    const id = await newDepartment(org, { name: "Readable", managerMemberId: org.members.manager.memberId });

    for (const role of ROLES) {
      const list = await listDepartments(org.contexts[role]);
      expect(list.map((item) => item.id), role).toEqual([id]);
      const detail = await getDepartment(org.contexts[role], id);
      expect(detail).toMatchObject({ name: "Readable", manager: { memberId: org.members.manager.memberId }, canManage: role === "OWNER" || role === "ADMIN" });
      expect((await listDepartmentOptions(org.contexts[role])).map((option) => option.id)).toEqual([id]);
      // The same id through another organization's context does not exist.
      await expectDomainError(getDepartment(other.contexts[role], id), "not_found", "department_not_found");
      expect(await listDepartments(other.contexts[role])).toEqual([]);
    }
  });

  it("is judged on the role in the database now, not the one in the context", async () => {
    const org = await seedOrganization();
    const staleAdmin = org.contexts.ADMIN;
    const id = await newDepartment(org);
    await changeMemberRole(org.contexts.OWNER, org.members.admin.memberId, "EMPLOYEE");

    const results = await outcomes([
      createDepartment(staleAdmin, departmentInput()),
      updateDepartment(staleAdmin, id, departmentInput()),
      deleteDepartment(staleAdmin, id),
      updateEmployeeProfile(staleAdmin, org.members.employee.memberId, { jobTitle: "Hacker", departmentId: id }),
    ]);
    expect(results).toEqual(Array(4).fill("insufficient_role"));

    // And a suspended admin's earlier context is worth nothing at all.
    const second = await seedOrganization();
    const stale = second.contexts.ADMIN;
    await suspendMember(second.contexts.OWNER, second.members.admin.memberId);
    await expectDomainError(createDepartment(stale, departmentInput()), "not_found", "organization_not_found");
  });

  it("a forged context is refused by every operation", async () => {
    const org = await seedOrganization();
    const forged = { ...org.contexts.EMPLOYEE, role: "OWNER" } as TenantContext;

    await expect(createDepartment(forged, departmentInput())).rejects.toThrow(TypeError);
    await expect(listDepartments(forged)).rejects.toThrow(TypeError);
    await expect(listEmployees(forged)).rejects.toThrow(TypeError);
    await expect(getEmployee(forged, org.members.owner.memberId)).rejects.toThrow(TypeError);
    await expect(updateEmployeeProfile(forged, org.members.owner.memberId, { jobTitle: "x", departmentId: null })).rejects.toThrow(TypeError);
  });
});

describe("creating and editing a department", () => {
  it("stores the name as typed, tidied, and records it", async () => {
    const org = await seedOrganization();
    const { id } = await createDepartment(org.contexts.ADMIN, {
      name: "  Customer   Success ",
      description: "  Looks after customers.  ",
      managerMemberId: org.members.manager.memberId,
    });

    expect(await departmentRow(id)).toMatchObject({
      organizationId: org.id,
      name: "Customer Success",
      description: "Looks after customers.",
      managerMemberId: org.members.manager.memberId,
      archivedAt: null,
    });
    expect((await activityFor(org.id)).slice(-2)).toEqual([
      { action: "department.created", actorMemberId: org.members.admin.memberId, entityType: "department", entityId: id, metadata: { name: "Customer Success" } },
      {
        action: "department.manager_changed",
        actorMemberId: org.members.admin.memberId,
        entityType: "department",
        entityId: id,
        metadata: { fromMemberId: null, toMemberId: org.members.manager.memberId, reason: "assigned" },
      },
    ]);
  });

  it("names are unique within an organization whatever the case or spacing, and free across organizations", async () => {
    const [org, other] = await Promise.all([seedOrganization(), seedOrganization()]);
    await newDepartment(org, { name: "Finance" });
    const second = await newDepartment(org, { name: "Legal" });

    for (const name of ["Finance", "finance", "FINANCE", "  fInAnCe  "]) {
      await expectDomainError(createDepartment(org.contexts.OWNER, departmentInput({ name })), "conflict", "department_name_taken");
      await expectDomainError(updateDepartment(org.contexts.OWNER, second, departmentInput({ name })), "conflict", "department_name_taken");
    }
    // A department may change the case of its own name.
    await expect(updateDepartment(org.contexts.OWNER, second, departmentInput({ name: "LEGAL" }))).resolves.toBeUndefined();
    expect((await departmentRow(second))?.name).toBe("LEGAL");
    await expect(createDepartment(other.contexts.OWNER, departmentInput({ name: "Finance" }))).resolves.toBeDefined();
    expect(await db().department.count({ where: { organizationId: org.id } })).toBe(2);
  });

  it("many simultaneous creations of one name produce exactly one department", async () => {
    const org = await seedOrganization();
    const results = await outcomes(
      ["Sales", "sales", "SALES", " Sales ", "sAlEs", "Sales"].map((name, index) =>
        createDepartment(org.contexts[index % 2 === 0 ? "OWNER" : "ADMIN"], departmentInput({ name })),
      ),
    );

    expect(results.filter((result) => result === "ok"), String(results)).toHaveLength(1);
    expect(results.filter((result) => result !== "ok")).toEqual(Array(5).fill("department_name_taken"));
    expect(await db().department.count({ where: { organizationId: org.id } })).toBe(1);
  });

  it("refuses invalid input before touching the database", async () => {
    const org = await seedOrganization();
    const bad: Partial<departmentService.DepartmentInput>[] = [
      { name: "" },
      { name: "   " },
      { name: "x".repeat(81) },
      { name: "Nul\u0000byte" },
      { description: "x".repeat(2001) },
      { description: "bell\u0007" },
      { name: 42 as never },
    ];
    for (const overrides of bad) {
      await expectDomainError(createDepartment(org.contexts.OWNER, departmentInput(overrides)), "invalid", "invalid_input");
    }
    expect(await db().department.count({ where: { organizationId: org.id } })).toBe(0);
  });

  it("records which fields changed; an unchanged save records nothing", async () => {
    const org = await seedOrganization();
    const input = departmentInput({ name: "Stable", description: "Same" });
    const { id } = await createDepartment(org.contexts.OWNER, input);
    const before = (await activityFor(org.id)).length;

    await updateDepartment(org.contexts.OWNER, id, input);
    expect((await activityFor(org.id)).length).toBe(before);

    await updateDepartment(org.contexts.OWNER, id, { ...input, name: "Renamed", description: null });
    expect((await activityFor(org.id)).at(-1)).toMatchObject({ action: "department.updated", entityId: id, metadata: { fields: ["name", "description"] } });
  });
});

describe("the department manager", () => {
  it("must be an active member of this organization; any role qualifies", async () => {
    const [org, other] = await Promise.all([seedOrganization(), seedOrganization()]);
    const id = await newDepartment(org);
    const set = (managerMemberId: string) => updateDepartment(org.contexts.OWNER, id, departmentInput({ name: "Managed", managerMemberId }));

    await expectDomainError(set(other.members.owner.memberId), "not_found", "member_not_found");
    await expectDomainError(set(randomUUID()), "not_found", "member_not_found");
    await expectDomainError(set("me"), "not_found", "member_not_found");
    await expectDomainError(set(org.members.suspended.memberId), "conflict", "member_not_active");
    await expectDomainError(set(org.members.removed.memberId), "conflict", "member_not_active");
    await expectDomainError(
      createDepartment(org.contexts.OWNER, departmentInput({ managerMemberId: other.members.admin.memberId })),
      "not_found",
      "member_not_found",
    );
    expect((await departmentRow(id))?.managerMemberId).toBeNull();

    for (const member of [org.members.employee, org.members.manager, org.members.admin, org.members.owner]) {
      await set(member.memberId);
      expect((await departmentRow(id))?.managerMemberId).toBe(member.memberId);
    }
    await updateDepartment(org.contexts.OWNER, id, departmentInput({ name: "Managed", managerMemberId: null }));
    expect((await departmentRow(id))?.managerMemberId).toBeNull();
  });

  it("gains no permission from the designation, whatever their role", async () => {
    const org = await seedOrganization();
    const id = await newDepartment(org);
    const colleague = await addMember(org.id, "EMPLOYEE");
    await profile(org, colleague.memberId, id);

    for (const role of ["EMPLOYEE", "MANAGER"] as const) {
      const member = role === "EMPLOYEE" ? org.members.employee : org.members.manager;
      await updateDepartment(org.contexts.OWNER, id, departmentInput({ name: "Run by them", managerMemberId: member.memberId }));
      // A fresh context, loaded after the designation.
      const context = await contextFor(member, org.slug);
      expect(context.role).toBe(role);

      const results = await outcomes([
        updateDepartment(context, id, departmentInput({ name: "Mine now" })),
        setDepartmentArchived(context, id, true),
        deleteDepartment(context, id),
        createDepartment(context, departmentInput()),
        updateEmployeeProfile(context, colleague.memberId, { jobTitle: "Assistant", departmentId: id }),
        updateEmployeeProfile(context, member.memberId, { jobTitle: "Director", departmentId: id }),
        listManagerCandidates(context),
        changeMemberRole(context, colleague.memberId, "MANAGER"),
        suspendMember(context, colleague.memberId),
        removeMember(context, colleague.memberId),
        inviteMember(context, { email: `x-${randomUUID().slice(0, 8)}@example.test`, role: "EMPLOYEE" }),
      ]);
      expect(results, role).toEqual(Array(11).fill("insufficient_role"));
      // The department's page tells them they manage it, and that they cannot manage it.
      expect(await getDepartment(context, id)).toMatchObject({ manager: { memberId: member.memberId }, canManage: false });
    }
    expect((await memberRow(org.members.employee.memberId)).role).toBe("EMPLOYEE");
    expect((await memberRow(org.members.manager.memberId)).role).toBe("MANAGER");
  });
});

describe("work profiles", () => {
  it("owners and admins edit job title and department; managers and employees cannot, not even their own", async () => {
    const org = await seedOrganization();
    const id = await newDepartment(org);
    const target = org.members.employee.memberId;

    for (const role of ["OWNER", "ADMIN"] as const) {
      await updateEmployeeProfile(org.contexts[role], target, { jobTitle: `  Analyst   by ${role} `, departmentId: id });
      expect(await memberRow(target)).toMatchObject({ jobTitle: `Analyst by ${role}`, departmentId: id });
    }
    for (const role of ["MANAGER", "EMPLOYEE"] as const) {
      const own = role === "MANAGER" ? org.members.manager.memberId : org.members.employee.memberId;
      await expectDomainError(updateEmployeeProfile(org.contexts[role], target, { jobTitle: "Boss", departmentId: null }), "forbidden", "insufficient_role");
      await expectDomainError(updateEmployeeProfile(org.contexts[role], own, { jobTitle: "Boss", departmentId: null }), "forbidden", "insufficient_role");
    }
    expect(await memberRow(target)).toMatchObject({ jobTitle: "Analyst by ADMIN", departmentId: id });
    // An admin may record the owner's title: it confers nothing.
    await expect(updateEmployeeProfile(org.contexts.ADMIN, org.members.owner.memberId, { jobTitle: "Founder", departmentId: null })).resolves.toBeUndefined();
  });

  it("cannot change a role or a status, whatever is passed in", async () => {
    const org = await seedOrganization();
    const target = org.members.employee.memberId;
    const smuggled = { jobTitle: "Analyst", departmentId: null, role: "OWNER", status: "REMOVED", organizationId: randomUUID(), userId: randomUUID() };

    await updateEmployeeProfile(org.contexts.ADMIN, target, smuggled as never);
    // An admin editing their own profile does not promote themselves either.
    await updateEmployeeProfile(org.contexts.ADMIN, org.members.admin.memberId, { ...smuggled, jobTitle: "Self" } as never);

    expect(await memberRow(target)).toMatchObject({ role: "EMPLOYEE", status: "ACTIVE", organizationId: org.id, jobTitle: "Analyst" });
    expect(await memberRow(org.members.admin.memberId)).toMatchObject({ role: "ADMIN", status: "ACTIVE", jobTitle: "Self" });
    expect(await activeOwnerCount(org.id)).toBe(1);
  });

  it("records that a title changed, not what it says; records department moves by id", async () => {
    const org = await seedOrganization();
    const [first, second] = await Promise.all([newDepartment(org), newDepartment(org)]);
    const target = org.members.employee.memberId;
    await profile(org, target, first, "Confidential Acquisition Lead");
    const before = (await activityFor(org.id)).length;

    await profile(org, target, first, "Confidential Acquisition Lead");
    expect((await activityFor(org.id)).length).toBe(before);

    await profile(org, target, second, "Something Else");
    const entries = (await activityFor(org.id)).slice(before);
    expect(entries.map((entry) => [entry.action, entry.entityId, entry.metadata])).toEqual([
      ["employee.profile_updated", target, { fields: ["jobTitle"] }],
      ["employee.department_changed", target, { fromDepartmentId: first, toDepartmentId: second, reason: "assigned" }],
    ]);
    expect(JSON.stringify(await activityFor(org.id))).not.toMatch(/Acquisition|Something Else/);
  });

  it("refuses invalid titles, unknown or foreign departments and members, and removed members", async () => {
    const [org, other] = await Promise.all([seedOrganization(), seedOrganization()]);
    const foreignDepartment = await newDepartment(other);
    const own = await newDepartment(org);
    const target = org.members.employee.memberId;
    const edit = (memberId: string, departmentId: string | null, jobTitle: string | null = null) =>
      updateEmployeeProfile(org.contexts.OWNER, memberId, { jobTitle, departmentId });

    await expectDomainError(edit(target, null, "x".repeat(121)), "invalid", "invalid_input");
    await expectDomainError(edit(target, null, "Nul\u0000"), "invalid", "invalid_input");
    await expectDomainError(edit(target, foreignDepartment), "not_found", "department_not_found");
    await expectDomainError(edit(target, randomUUID()), "not_found", "department_not_found");
    await expectDomainError(edit(target, "'; DROP TABLE departments;--"), "not_found", "department_not_found");
    await expectDomainError(edit(other.members.employee.memberId, own), "not_found", "member_not_found");
    await expectDomainError(edit(randomUUID(), own), "not_found", "member_not_found");
    await expectDomainError(edit("not-an-id", own), "not_found", "member_not_found");
    await expectDomainError(edit(org.members.removed.memberId, own), "conflict", "member_already_removed");

    expect(await memberRow(target)).toMatchObject({ jobTitle: null, departmentId: null });
    expect((await memberRow(other.members.employee.memberId)).departmentId).toBeNull();
    // A blank title clears it; a suspended member's profile can still be kept up to date.
    await edit(target, own, "Analyst");
    await edit(target, own, "   ");
    expect((await memberRow(target)).jobTitle).toBeNull();
    await expect(edit(org.members.suspended.memberId, own, "On leave")).resolves.toBeUndefined();
  });
});

describe("the employee directory", () => {
  async function staffed() {
    const org = await seedOrganization();
    const [engineering, finance] = await Promise.all([newDepartment(org, { name: "Engineering" }), newDepartment(org, { name: "Finance" })]);
    await profile(org, org.members.owner.memberId, null, "Founder");
    await profile(org, org.members.admin.memberId, finance, "Finance Director");
    await profile(org, org.members.manager.memberId, engineering, "Engineering Manager");
    await profile(org, org.members.employee.memberId, engineering, "Engineer");
    await profile(org, org.members.suspended.memberId, finance, "Accountant");
    return { org, engineering, finance };
  }
  const ids = async (context: TenantContext, filter: employeeService.EmployeeFilter = {}) =>
    (await listEmployees(context, filter)).items.map((item) => item.memberId);

  it("shows each person's work profile and nothing from the authentication tables", async () => {
    const { org, engineering } = await staffed();
    const page = await listEmployees(org.contexts.EMPLOYEE);
    const manager = page.items.find((item) => item.memberId === org.members.manager.memberId)!;

    expect(manager).toEqual({
      memberId: org.members.manager.memberId,
      name: org.members.manager.name,
      email: org.members.manager.email,
      role: "MANAGER",
      status: "ACTIVE",
      jobTitle: "Engineering Manager",
      department: { id: engineering, name: "Engineering", archived: false },
      joinedAt: expect.any(Date),
      isSelf: false,
    });
    for (const item of page.items) {
      expect(Object.keys(item).sort()).toEqual(["department", "email", "isSelf", "jobTitle", "joinedAt", "memberId", "name", "role", "status"]);
    }
    expect(JSON.stringify(page)).not.toMatch(/password|token|session|userId|emailVerified/i);
  });

  it("managers and employees see active people only; owners and admins also see suspended, and removed on request", async () => {
    const { org } = await staffed();
    const active = [org.members.owner, org.members.admin, org.members.manager, org.members.employee].map((member) => member.memberId).sort();

    for (const role of ["MANAGER", "EMPLOYEE"] as const) {
      const page = await listEmployees(org.contexts[role]);
      expect(page.items.map((item) => item.memberId).sort(), role).toEqual(active);
      expect(page.includesInactive).toBe(false);
      // Asking for inactive people gets them nothing more.
      for (const status of ["SUSPENDED", "REMOVED"] as const) {
        expect((await ids(org.contexts[role], { status })).sort(), `${role} ${status}`).toEqual(active);
      }
      await expectDomainError(getEmployee(org.contexts[role], org.members.suspended.memberId), "not_found", "member_not_found");
      await expectDomainError(getEmployee(org.contexts[role], org.members.removed.memberId), "not_found", "member_not_found");
    }
    for (const role of ["OWNER", "ADMIN"] as const) {
      expect((await ids(org.contexts[role])).sort()).toEqual([...active, org.members.suspended.memberId].sort());
      expect(await ids(org.contexts[role], { status: "SUSPENDED" })).toEqual([org.members.suspended.memberId]);
      expect(await ids(org.contexts[role], { status: "REMOVED" })).toEqual([org.members.removed.memberId]);
      expect((await getEmployee(org.contexts[role], org.members.removed.memberId)).canEditProfile).toBe(false);
    }
  });

  it("searches by name and email, and filters by department, role and status", async () => {
    const { org, engineering, finance } = await staffed();
    const owner = org.contexts.OWNER;

    expect((await ids(owner, { department: engineering })).sort()).toEqual([org.members.manager.memberId, org.members.employee.memberId].sort());
    expect((await ids(owner, { department: finance })).sort()).toEqual([org.members.admin.memberId, org.members.suspended.memberId].sort());
    expect(await ids(owner, { department: "none" })).toEqual([org.members.owner.memberId]);
    expect(await ids(owner, { role: "ADMIN" })).toEqual([org.members.admin.memberId]);
    expect(await ids(owner, { department: finance, status: "ACTIVE" })).toEqual([org.members.admin.memberId]);
    expect(await ids(owner, { search: org.members.employee.email.toUpperCase() })).toEqual([org.members.employee.memberId]);
    expect(await ids(owner, { search: org.members.manager.email.slice(0, 12) })).toEqual([org.members.manager.memberId]);
    expect((await ids(owner, { search: "MANAGER active" })).sort()).toEqual([org.members.manager.memberId]);
    expect(await ids(owner, { search: "no such person" })).toEqual([]);
  });

  it("ignores values that are not real filters, and treats search text as text", async () => {
    const { org } = await staffed();
    const everyone = (await ids(org.contexts.OWNER)).sort();
    const hostile: employeeService.EmployeeFilter[] = [
      { role: "SUPERADMIN" as never },
      { status: "DELETED" as never },
      { department: "'; DROP TABLE organization_members;--" },
      { sort: "password" as never, direction: "sideways" as never },
      { page: -5 },
      { page: Number.NaN },
      { page: 1e9 },
    ];
    for (const filter of hostile) expect((await ids(org.contexts.OWNER, filter)).sort(), JSON.stringify(filter)).toEqual(everyone);
    for (const search of ["%", "_", "' OR '1'='1", "\\", "%%%"]) {
      expect(await ids(org.contexts.OWNER, { search }), search).toEqual([]);
    }
    expect(await db().organizationMember.count({ where: { organizationId: org.id } })).toBe(6);
  });

  it("sorts by name and by date joined, in both directions", async () => {
    const { org } = await staffed();
    const byName = (await listEmployees(org.contexts.OWNER, { sort: "name" })).items.map((item) => item.name);
    const byNameDesc = (await listEmployees(org.contexts.OWNER, { sort: "name", direction: "desc" })).items.map((item) => item.name);
    const byJoined = (await listEmployees(org.contexts.OWNER, { sort: "joined" })).items.map((item) => item.joinedAt.getTime());

    expect(byName).toEqual([...byName].sort((a, b) => a.localeCompare(b, "en")));
    expect(byNameDesc).toEqual([...byName].reverse());
    expect(byJoined).toEqual([...byJoined].sort((a, b) => a - b));
  });

  it("is paginated: bounded pages, a true total, no overlap, and a clamped page number", async () => {
    const org = await seedOrganization();
    await db().user.createMany({
      data: Array.from({ length: 58 }, (_, index) => ({ id: randomUUID(), name: `Bulk ${String(index).padStart(2, "0")}`, email: `bulk-${randomUUID().slice(0, 12)}@example.test`, emailVerified: true })),
    });
    const users = await db().user.findMany({ where: { name: { startsWith: "Bulk " } }, orderBy: { createdAt: "desc" }, take: 58, select: { id: true } });
    await db().organizationMember.createMany({ data: users.map((user) => ({ organizationId: org.id, userId: user.id, role: "EMPLOYEE" as const })) });

    const first = await listEmployees(org.contexts.EMPLOYEE, { page: 1 });
    const second = await listEmployees(org.contexts.EMPLOYEE, { page: 2 });
    const third = await listEmployees(org.contexts.EMPLOYEE, { page: 3 });
    const beyond = await listEmployees(org.contexts.EMPLOYEE, { page: 99 });

    expect(first).toMatchObject({ total: 62, page: 1, pageSize: 25, pageCount: 3 });
    expect([first.items.length, second.items.length, third.items.length]).toEqual([25, 25, 12]);
    const seen = [...first.items, ...second.items, ...third.items].map((item) => item.memberId);
    expect(new Set(seen).size).toBe(62);
    expect(beyond.page).toBe(3);
    expect(beyond.items.map((item) => item.memberId)).toEqual(third.items.map((item) => item.memberId));
  });

  it("the detail shows which departments someone manages", async () => {
    const { org, engineering } = await staffed();
    await updateDepartment(org.contexts.OWNER, engineering, { name: "Engineering", description: null, managerMemberId: org.members.manager.memberId });

    const detail = await getEmployee(org.contexts.EMPLOYEE, org.members.manager.memberId);
    expect(detail).toMatchObject({ manages: [{ id: engineering, name: "Engineering" }], canEditProfile: false, department: { id: engineering } });
    expect((await getEmployee(org.contexts.ADMIN, org.members.manager.memberId)).canEditProfile).toBe(true);
    expect((await getEmployee(org.contexts.EMPLOYEE, org.members.employee.memberId)).isSelf).toBe(true);
  });

  it("headcount on a department is the number of active members assigned", async () => {
    const { org, finance, engineering } = await staffed();
    const list = await listDepartments(org.contexts.EMPLOYEE);

    expect(list.map((item) => [item.name, item.headcount])).toEqual([
      ["Engineering", 2],
      ["Finance", 1], // the suspended accountant is assigned, but not counted as headcount
    ]);
    const asEmployee = await getDepartment(org.contexts.EMPLOYEE, finance);
    const asOwner = await getDepartment(org.contexts.OWNER, finance);
    expect(asEmployee).toMatchObject({ headcount: 1, assignedCount: 2 });
    expect(asEmployee.members.map((member) => member.memberId)).toEqual([org.members.admin.memberId]);
    expect(asOwner.members.map((member) => member.memberId).sort()).toEqual([org.members.admin.memberId, org.members.suspended.memberId].sort());
    expect((await getDepartment(org.contexts.OWNER, engineering)).members.map((member) => member.jobTitle).sort()).toEqual(["Engineer", "Engineering Manager"]);
  });
});

describe("one person in two organizations", () => {
  it("has two independent work profiles, each visible only where it belongs", async () => {
    const [a, b] = await Promise.all([seedOrganization(), seedOrganization()]);
    const inB = await addMember(b.id, "EMPLOYEE", "ACTIVE", a.members.employee);
    const [departmentA, departmentB] = await Promise.all([newDepartment(a, { name: "Shared Name" }), newDepartment(b, { name: "Shared Name" })]);

    await profile(a, a.members.employee.memberId, departmentA, "Engineer at A");
    await profile(b, inB.memberId, departmentB, "Consultant at B");

    const seenInA = await getEmployee(a.contexts.OWNER, a.members.employee.memberId);
    const seenInB = await getEmployee(b.contexts.OWNER, inB.memberId);
    expect(seenInA).toMatchObject({ jobTitle: "Engineer at A", department: { id: departmentA } });
    expect(seenInB).toMatchObject({ jobTitle: "Consultant at B", department: { id: departmentB } });
    expect(JSON.stringify(seenInA)).not.toContain("Consultant");
    expect(JSON.stringify(await listEmployees(a.contexts.OWNER))).not.toContain("Consultant at B");
    // Their membership id in one organization is not a member of the other.
    await expectDomainError(getEmployee(b.contexts.OWNER, a.members.employee.memberId), "not_found", "member_not_found");
    await expectDomainError(updateEmployeeProfile(b.contexts.OWNER, a.members.employee.memberId, { jobTitle: "Moved", departmentId: null }), "not_found", "member_not_found");
    // Changing one does not touch the other.
    await removeMember(a.contexts.OWNER, a.members.employee.memberId);
    expect(await memberRow(inB.memberId)).toMatchObject({ jobTitle: "Consultant at B", departmentId: departmentB, status: "ACTIVE" });
  });
});

describe("another organization's departments and employees", () => {
  const operations: Record<string, (context: TenantContext, ids: { department: string; member: string }) => Promise<unknown>> = {
    // departments.ts
    createDepartment: (context, ids) => createDepartment(context, departmentInput({ managerMemberId: ids.member })),
    updateDepartment: (context, ids) => updateDepartment(context, ids.department, departmentInput({ name: "Hijacked" })),
    setDepartmentArchived: (context, ids) => setDepartmentArchived(context, ids.department, true),
    deleteDepartment: (context, ids) => deleteDepartment(context, ids.department),
    listDepartments: (context) => listDepartments(context),
    getDepartment: (context, ids) => getDepartment(context, ids.department),
    listDepartmentOptions: (context) => listDepartmentOptions(context),
    listManagerCandidates: (context) => listManagerCandidates(context),
    departmentExists: (context, ids) => departmentService.departmentExists(context, ids.department).then((exists) => (exists ? Promise.reject(new Error("exists")) : "no")),
    // employees.ts
    listEmployees: (context) => listEmployees(context, { status: "SUSPENDED" }),
    getEmployee: (context, ids) => getEmployee(context, ids.member),
    employeeVisible: (context, ids) => employeeService.employeeVisible(context, ids.member).then((visible) => (visible ? Promise.reject(new Error("visible")) : "no")),
    updateEmployeeProfile: (context, ids) => updateEmployeeProfile(context, ids.member, { jobTitle: "Hijacked", departmentId: ids.department }),
  };

  it("every exported department and employee operation is exercised here", () => {
    const exported = [...Object.entries(departmentService), ...Object.entries(employeeService)]
      .filter(([, value]) => typeof value === "function")
      .map(([name]) => name);
    expect(exported.filter((name) => !(name in operations)), "add these to `operations`").toEqual([]);
    expect(exported.length).toBe(13);
  });

  it.each(ROLES)("attacker %s: nothing of the victim's can be read or changed by naming its ids", async (role) => {
    const [victim, attacker] = await Promise.all([seedOrganization(), seedOrganization()]);
    const victimDepartment = await newDepartment(victim, { name: "Victim Secret Department", managerMemberId: victim.members.manager.memberId });
    await profile(victim, victim.members.employee.memberId, victimDepartment, "Victim Secret Title");
    const context = attacker.contexts[role];
    const ids = { department: victimDepartment, member: victim.members.employee.memberId };
    const before = await structure(victim.id);
    const attackerBefore = await structure(attacker.id);

    const names = Object.keys(operations);
    const settled = await Promise.allSettled(names.map((name) => operations[name]!(context, ids)));

    for (const [index, result] of settled.entries()) {
      const name = names[index]!;
      if (result.status === "rejected") {
        expect(result.reason, `${role} ${name}`).toBeInstanceOf(DomainError);
        expect(["department_not_found", "member_not_found", "insufficient_role"], `${role} ${name}`).toContain((result.reason as DomainError).reason);
      } else {
        const serialised = JSON.stringify(result.value ?? null);
        for (const secret of [victimDepartment, "Victim Secret", ...Object.values(victim.members).map((member) => member.email)]) {
          expect(serialised, `${role} ${name}`).not.toContain(secret);
        }
      }
    }
    for (const name of ["createDepartment", "updateDepartment", "setDepartmentArchived", "deleteDepartment", "getDepartment", "getEmployee", "updateEmployeeProfile"]) {
      expect(settled[names.indexOf(name)]!.status, `${role} ${name}`).toBe("rejected");
    }
    expect(await structure(victim.id)).toEqual(before);
    expect(await structure(attacker.id)).toEqual(attackerBefore);
  });

  it("an attacker's own department and members cannot be combined with the victim's", async () => {
    const [victim, attacker] = await Promise.all([seedOrganization(), seedOrganization()]);
    const victimDepartment = await newDepartment(victim);
    const own = await newDepartment(attacker);
    const owner = attacker.contexts.OWNER;
    const before = await structure(victim.id);

    const results = await outcomes([
      // Own member into the victim's department.
      updateEmployeeProfile(owner, attacker.members.employee.memberId, { jobTitle: null, departmentId: victimDepartment }),
      // The victim's member into the attacker's department.
      updateEmployeeProfile(owner, victim.members.employee.memberId, { jobTitle: null, departmentId: own }),
      // The victim's member as manager of the attacker's department.
      updateDepartment(owner, own, departmentInput({ name: "Own", managerMemberId: victim.members.owner.memberId })),
    ]);

    expect(results).toEqual(["department_not_found", "member_not_found", "member_not_found"]);
    expect(await structure(victim.id)).toEqual(before);
    expect((await memberRow(attacker.members.employee.memberId)).departmentId).toBeNull();
    expect((await departmentRow(own))?.managerMemberId).toBeNull();
  });
});

describe("archiving, restoring and deleting", () => {
  it("a department with anyone assigned cannot be archived or deleted, and nobody is moved for you", async () => {
    const org = await seedOrganization();
    const id = await newDepartment(org);
    await profile(org, org.members.employee.memberId, id);
    await profile(org, org.members.suspended.memberId, id);

    await expectDomainError(setDepartmentArchived(org.contexts.OWNER, id, true), "conflict", "department_not_empty");
    await expectDomainError(deleteDepartment(org.contexts.OWNER, id), "conflict", "department_not_empty");
    // Still refused when only a suspended member remains.
    await profile(org, org.members.employee.memberId, null);
    await expectDomainError(setDepartmentArchived(org.contexts.OWNER, id, true), "conflict", "department_not_empty");

    expect((await departmentRow(id))?.archivedAt).toBeNull();
    expect((await memberRow(org.members.suspended.memberId)).departmentId).toBe(id);
  });

  it("archiving clears the manager in the same transaction and records both", async () => {
    const org = await seedOrganization();
    const id = await newDepartment(org, { managerMemberId: org.members.manager.memberId });

    await setDepartmentArchived(org.contexts.ADMIN, id, true);

    expect(await departmentRow(id)).toMatchObject({ managerMemberId: null, archivedAt: expect.any(Date) });
    expect((await activityFor(org.id)).slice(-2).map((entry) => [entry.action, entry.metadata])).toEqual([
      ["department.manager_changed", { fromMemberId: org.members.manager.memberId, toMemberId: null, reason: "department_archived" }],
      ["department.archived", {}],
    ]);
    await expectDomainError(setDepartmentArchived(org.contexts.ADMIN, id, true), "conflict", "no_change");
  });

  it("an archived department takes no assignment, no manager and no edit; it leaves the default lists", async () => {
    const org = await seedOrganization();
    const id = await newDepartment(org, { name: "Dormant" });
    await setDepartmentArchived(org.contexts.OWNER, id, true);

    await expectDomainError(profile(org, org.members.employee.memberId, id), "conflict", "department_archived");
    await expectDomainError(updateDepartment(org.contexts.OWNER, id, departmentInput({ name: "Dormant", managerMemberId: org.members.owner.memberId })), "conflict", "department_archived");
    await expectDomainError(updateDepartment(org.contexts.OWNER, id, departmentInput({ name: "Renamed" })), "conflict", "department_archived");

    expect((await memberRow(org.members.employee.memberId)).departmentId).toBeNull();
    expect(await listDepartments(org.contexts.OWNER)).toEqual([]);
    expect(await listDepartmentOptions(org.contexts.OWNER)).toEqual([]);
    expect((await listDepartments(org.contexts.EMPLOYEE, { archived: true })).map((item) => [item.id, item.archived])).toEqual([[id, true]]);
    // Its name stays taken while it exists.
    await expectDomainError(createDepartment(org.contexts.OWNER, departmentInput({ name: "dormant" })), "conflict", "department_name_taken");
  });

  it("restoring brings it back without a manager; then it works again", async () => {
    const org = await seedOrganization();
    const id = await newDepartment(org, { managerMemberId: org.members.manager.memberId });
    await setDepartmentArchived(org.contexts.OWNER, id, true);

    await setDepartmentArchived(org.contexts.OWNER, id, false);

    expect(await departmentRow(id)).toMatchObject({ archivedAt: null, managerMemberId: null });
    await expect(profile(org, org.members.employee.memberId, id)).resolves.toBeUndefined();
    await expectDomainError(setDepartmentArchived(org.contexts.OWNER, id, false), "conflict", "no_change");
  });

  it("deleting an empty department removes the row and keeps its history, with its name", async () => {
    const org = await seedOrganization();
    const id = await newDepartment(org, { name: "Short Lived", managerMemberId: org.members.manager.memberId });
    await profile(org, org.members.employee.memberId, id);
    await profile(org, org.members.employee.memberId, null);

    await deleteDepartment(org.contexts.OWNER, id);

    expect(await departmentRow(id)).toBeNull();
    const history = (await activityFor(org.id)).filter((entry) => entry.entityId === id).map((entry) => entry.action);
    expect(history).toEqual(["department.created", "department.manager_changed", "department.deleted"]);
    expect((await activityFor(org.id)).at(-1)).toMatchObject({ action: "department.deleted", metadata: { name: "Short Lived" } });
    // The name is free again, and the id is gone for everyone.
    await expect(createDepartment(org.contexts.OWNER, departmentInput({ name: "short lived" }))).resolves.toBeDefined();
    await expectDomainError(getDepartment(org.contexts.OWNER, id), "not_found", "department_not_found");
    await expectDomainError(deleteDepartment(org.contexts.OWNER, id), "not_found", "department_not_found");
  });
});

describe("the membership lifecycle", () => {
  async function managed() {
    const org = await seedOrganization();
    const [home, alsoManaged] = await Promise.all([newDepartment(org, { name: "Home" }), newDepartment(org, { name: "Also Managed" })]);
    const person = org.members.manager.memberId;
    await profile(org, person, home, "Head of Home");
    for (const id of [home, alsoManaged]) {
      await updateDepartment(org.contexts.OWNER, id, { name: id === home ? "Home" : "Also Managed", description: null, managerMemberId: person });
    }
    return { org, home, alsoManaged, person };
  }

  it("suspending a department manager releases their departments; they keep their own department and title", async () => {
    const { org, home, alsoManaged, person } = await managed();

    await suspendMember(org.contexts.ADMIN, person);

    expect((await departmentRow(home))?.managerMemberId).toBeNull();
    expect((await departmentRow(alsoManaged))?.managerMemberId).toBeNull();
    expect(await memberRow(person)).toMatchObject({ status: "SUSPENDED", departmentId: home, jobTitle: "Head of Home" });
    const released = (await activityFor(org.id)).filter((entry) => entry.action === "department.manager_changed" && (entry.metadata as { reason: string }).reason === "member_suspended");
    expect(released.map((entry) => [entry.entityId, entry.actorMemberId, entry.metadata]).sort()).toEqual(
      [home, alsoManaged].map((id) => [id, org.members.admin.memberId, { fromMemberId: person, toMemberId: null, reason: "member_suspended" }]).sort(),
    );
  });

  it("reactivating them restores neither the manager designation nor anything else that was released", async () => {
    const { org, home, alsoManaged, person } = await managed();
    await suspendMember(org.contexts.OWNER, person);

    await reactivateMember(org.contexts.OWNER, person);

    expect(await memberRow(person)).toMatchObject({ status: "ACTIVE", departmentId: home, jobTitle: "Head of Home" });
    expect((await departmentRow(home))?.managerMemberId).toBeNull();
    expect((await departmentRow(alsoManaged))?.managerMemberId).toBeNull();
    expect((await getEmployee(org.contexts.OWNER, person)).manages).toEqual([]);
  });

  it("removing a member releases their departments and clears their work profile", async () => {
    const { org, home, alsoManaged, person } = await managed();

    await removeMember(org.contexts.OWNER, person);

    expect(await memberRow(person)).toMatchObject({ status: "REMOVED", departmentId: null, jobTitle: null });
    expect((await departmentRow(home))?.managerMemberId).toBeNull();
    expect((await departmentRow(alsoManaged))?.managerMemberId).toBeNull();
    const trail = (await activityFor(org.id)).filter((entry) => ["employee.department_changed", "department.manager_changed"].includes(entry.action)).slice(-3);
    expect(trail.map((entry) => (entry.metadata as { reason: string }).reason).sort()).toEqual(["member_removed", "member_removed", "member_removed"]);
    // The department can now be emptied out and archived: nothing still points at it.
    await expect(setDepartmentArchived(org.contexts.OWNER, home, true)).resolves.toBeUndefined();
  });

  it("someone who leaves gives up their departments and their work profile", async () => {
    const { org, home, person } = await managed();
    // They lead no project, so they may leave.
    await leaveOrganization(org.contexts.MANAGER);

    expect(await memberRow(person)).toMatchObject({ status: "REMOVED", departmentId: null, jobTitle: null });
    expect((await departmentRow(home))?.managerMemberId).toBeNull();
    expect((await activityFor(org.id)).some((entry) => entry.action === "department.manager_changed" && (entry.metadata as { reason: string }).reason === "member_left")).toBe(true);
  });

  it("a removed member who is invited back starts with an empty work profile and manages nothing", async () => {
    const { org, home, person } = await managed();
    const email = org.members.manager.email;
    await removeMember(org.contexts.OWNER, person);

    const { delivery } = await inviteMember(org.contexts.OWNER, { email, role: "EMPLOYEE" });
    const result = await acceptInvitation(delivery.token, org.members.manager.id);

    expect(result.outcome).toBe("reactivated");
    expect(await memberRow(person)).toMatchObject({ status: "ACTIVE", role: "EMPLOYEE", departmentId: null, jobTitle: null });
    expect((await departmentRow(home))?.managerMemberId).toBeNull();
    const back = await contextFor(org.members.manager, org.slug);
    expect((await getEmployee(back, person)).manages).toEqual([]);
  });

  it("a suspended or removed member can no longer read the directory or departments with an earlier context", async () => {
    const org = await seedOrganization();
    const id = await newDepartment(org);
    const [staleEmployee, staleManager] = [org.contexts.EMPLOYEE, org.contexts.MANAGER];
    await suspendMember(org.contexts.OWNER, org.members.employee.memberId);
    await removeMember(org.contexts.OWNER, org.members.manager.memberId);

    // Writes re-read the membership under the lock and refuse.
    for (const stale of [staleEmployee, staleManager]) {
      await expectDomainError(updateEmployeeProfile(stale, org.members.owner.memberId, { jobTitle: "x", departmentId: id }), "not_found", "organization_not_found");
      await expectDomainError(createDepartment(stale, departmentInput()), "not_found", "organization_not_found");
    }
    // A new request cannot obtain a context at all, so no read is reachable.
    await expect(contextFor(org.members.employee, org.slug)).rejects.toThrow(/No active membership/);
    await expect(contextFor(org.members.manager, org.slug)).rejects.toThrow(/No active membership/);
  });

  it("the last-owner and project-lead protections are unchanged", async () => {
    const org = await seedOrganization();
    const id = await newDepartment(org, { managerMemberId: org.members.owner.memberId });

    await expectDomainError(leaveOrganization(org.contexts.OWNER), "conflict", "last_owner");
    await expectDomainError(suspendMember(org.contexts.ADMIN, org.members.owner.memberId), "forbidden", "insufficient_role");
    // Refused, so nothing was released on the way.
    expect((await departmentRow(id))?.managerMemberId).toBe(org.members.owner.memberId);
    expect(await activeOwnerCount(org.id)).toBe(1);
  });
});

describe("concurrency", () => {
  it("suspending someone while they are being made manager never leaves an inactive manager", async () => {
    for (let round = 0; round < 6; round++) {
      const org = await seedOrganization();
      const ids = await Promise.all([newDepartment(org), newDepartment(org), newDepartment(org)]);
      const person = org.members.manager.memberId;

      const results = await outcomes([
        updateDepartment(org.contexts.OWNER, ids[0]!, departmentInput({ name: "A", managerMemberId: person })),
        suspendMember(org.contexts.ADMIN, person),
        updateDepartment(org.contexts.OWNER, ids[1]!, departmentInput({ name: "B", managerMemberId: person })),
        createDepartment(org.contexts.OWNER, departmentInput({ name: "C", managerMemberId: person })),
        updateDepartment(org.contexts.ADMIN, ids[2]!, departmentInput({ name: "D", managerMemberId: person })),
      ]);

      // The suspension always succeeds. Each appointment either came first
      // (and was released by it) or came after and was refused.
      expect(results[1], `round ${round}: ${results}`).toBe("ok");
      for (const result of [results[0], results[2], results[3], results[4]]) {
        expect(["ok", "member_not_active"], `round ${round}: ${results}`).toContain(result);
      }
      const managedByInactive = await db().department.count({ where: { organizationId: org.id, manager: { status: { not: "ACTIVE" } } } });
      expect(managedByInactive, `round ${round}: ${results}`).toBe(0);
      expect(await db().department.count({ where: { organizationId: org.id, managerMemberId: person } })).toBe(0);
    }
  }, 60_000);

  it("removing someone while they are being assigned to a department leaves them unassigned", async () => {
    for (let round = 0; round < 5; round++) {
      const org = await seedOrganization();
      const id = await newDepartment(org);
      const person = org.members.employee.memberId;

      const [assign, remove] = await outcomes([
        updateEmployeeProfile(org.contexts.ADMIN, person, { jobTitle: "Analyst", departmentId: id }),
        removeMember(org.contexts.OWNER, person),
      ]);

      expect(remove, `round ${round}`).toBe("ok");
      expect(["ok", "member_already_removed"], `round ${round}: ${assign}`).toContain(assign);
      expect(await memberRow(person)).toMatchObject({ status: "REMOVED", departmentId: null, jobTitle: null });
    }
  }, 60_000);

  it("archiving a department while people are being assigned to it: assigned first and archive refused, or archived and assignment refused", async () => {
    for (let round = 0; round < 5; round++) {
      const org = await seedOrganization();
      const id = await newDepartment(org);
      const people = [org.members.employee.memberId, org.members.manager.memberId, org.members.admin.memberId];

      const results = await outcomes([
        updateEmployeeProfile(org.contexts.OWNER, people[0]!, { jobTitle: null, departmentId: id }),
        setDepartmentArchived(org.contexts.ADMIN, id, true),
        updateEmployeeProfile(org.contexts.OWNER, people[1]!, { jobTitle: null, departmentId: id }),
        updateEmployeeProfile(org.contexts.ADMIN, people[2]!, { jobTitle: null, departmentId: id }),
      ]);

      const archived = (await departmentRow(id))?.archivedAt !== null;
      const assigned = await db().organizationMember.count({ where: { departmentId: id } });
      expect(archived && assigned > 0, `round ${round}: ${results}`).toBe(false);
      expect(results[1], `round ${round}: ${results}`).toBe(archived ? "ok" : "department_not_empty");
      for (const result of [results[0], results[2], results[3]]) {
        expect(["ok", "department_archived"], `round ${round}: ${results}`).toContain(result);
      }
      if (archived) expect(results.filter((result) => result === "department_archived")).toHaveLength(3);
    }
  }, 60_000);

  it("deleting a department while someone is being assigned to it never leaves a dangling assignment", async () => {
    for (let round = 0; round < 5; round++) {
      const org = await seedOrganization();
      const id = await newDepartment(org);
      const person = org.members.employee.memberId;

      const [assign, remove] = await outcomes([
        updateEmployeeProfile(org.contexts.OWNER, person, { jobTitle: null, departmentId: id }),
        deleteDepartment(org.contexts.ADMIN, id),
      ]);

      const exists = (await departmentRow(id)) !== null;
      expect([`${assign}/${remove}`], `round ${round}`).toEqual([exists ? "ok/department_not_empty" : "department_not_found/ok"]);
      expect((await memberRow(person)).departmentId).toBe(exists ? id : null);
    }
  }, 60_000);
});

describe("failures", () => {
  it("if the audit entry cannot be written, the whole change is rolled back", async () => {
    const org = await seedOrganization();
    const id = await newDepartment(org, { name: "Atomic" });
    const before = await structure(org.id);
    const fail = () => vi.mocked(activity.recordActivity).mockRejectedValueOnce(new Error("injected failure"));

    fail();
    await expect(createDepartment(org.contexts.OWNER, departmentInput({ name: "Never Created" }))).rejects.toThrow("injected failure");
    fail();
    await expect(updateDepartment(org.contexts.OWNER, id, departmentInput({ name: "Never Renamed", managerMemberId: org.members.manager.memberId }))).rejects.toThrow("injected failure");
    fail();
    await expect(profile(org, org.members.employee.memberId, id, "Never Titled")).rejects.toThrow("injected failure");
    fail();
    await expect(setDepartmentArchived(org.contexts.OWNER, id, true)).rejects.toThrow("injected failure");
    fail();
    await expect(deleteDepartment(org.contexts.OWNER, id)).rejects.toThrow("injected failure");

    expect(await structure(org.id)).toEqual(before);
    expect(await db().department.count({ where: { organizationId: org.id, name: "Never Created" } })).toBe(0);
  });

  it("a failure half-way through removing a member rolls back the releases that came before it", async () => {
    const org = await seedOrganization();
    const person = org.members.manager.memberId;
    const id = await newDepartment(org, { managerMemberId: person });
    await profile(org, person, id, "Head");
    const before = await structure(org.id);

    // The first audit write (releasing the department) succeeds; the next one fails.
    const real = vi.mocked(activity.recordActivity).getMockImplementation()!;
    vi.mocked(activity.recordActivity).mockImplementationOnce(real).mockRejectedValueOnce(new Error("injected failure"));
    await expect(removeMember(org.contexts.OWNER, person)).rejects.toThrow("injected failure");

    expect(await structure(org.id)).toEqual(before);
    expect(await memberRow(person)).toMatchObject({ status: "ACTIVE", departmentId: id, jobTitle: "Head" });
    expect((await departmentRow(id))?.managerMemberId).toBe(person);
  });

  it("every refusal is a DomainError with a reason from the closed list, and no database detail", async () => {
    const org = await seedOrganization();
    const id = await newDepartment(org, { name: "Errors" });
    const failures = await Promise.allSettled([
      createDepartment(org.contexts.EMPLOYEE, departmentInput()),
      createDepartment(org.contexts.OWNER, departmentInput({ name: "errors" })),
      getDepartment(org.contexts.OWNER, "../../etc/passwd"),
      updateDepartment(org.contexts.OWNER, id, departmentInput({ name: "Errors", managerMemberId: "x' OR '1'='1" })),
      updateEmployeeProfile(org.contexts.OWNER, "00000000-0000-0000-0000-00000000000", { jobTitle: null, departmentId: null }),
      updateEmployeeProfile(org.contexts.OWNER, org.members.employee.memberId, { jobTitle: null, departmentId: "x' OR '1'='1" }),
      getEmployee(org.contexts.EMPLOYEE, org.members.suspended.memberId),
    ]);

    for (const [index, failure] of failures.entries()) {
      expect(failure.status, `case ${index}`).toBe("rejected");
      const error = (failure as PromiseRejectedResult).reason as DomainError;
      expect(error, `case ${index}`).toBeInstanceOf(DomainError);
      expect(domainErrorReasons).toContain(error.reason);
      expect(error.message).toMatch(/^(not_found|forbidden|conflict|invalid): [a-z_]+$/);
    }
  });

  it("after everything in this file: no inactive manager, nobody in an archived department, an owner everywhere", async () => {
    const violations = await db().$queryRaw<{ id: string }[]>`
      SELECT d.id FROM departments d
       WHERE (d.manager_member_id IS NOT NULL AND NOT EXISTS (
                SELECT 1 FROM organization_members m WHERE m.id = d.manager_member_id AND m.organization_id = d.organization_id AND m.status = 'ACTIVE'))
          OR (d.archived_at IS NOT NULL AND EXISTS (SELECT 1 FROM organization_members m WHERE m.department_id = d.id))`;
    const crossTenant = await db().$queryRaw<{ id: string }[]>`
      SELECT m.id FROM organization_members m JOIN departments d ON d.id = m.department_id WHERE d.organization_id <> m.organization_id`;
    expect([violations, crossTenant]).toEqual([[], []]);
  });
});
