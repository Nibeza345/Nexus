import { randomUUID } from "node:crypto";

import { afterAll, describe, expect, it } from "vitest";

import { db } from "@/server/db/client";
import { DomainError, domainErrorReasons } from "@/server/errors";
import {
  changeMemberRole,
  leaveOrganization,
  reactivateMember,
  removeMember,
  suspendMember,
} from "@/server/organizations/members";
import * as projectService from "@/server/projects/projects";
import * as taskService from "@/server/projects/tasks";
import { TASK_STATUSES, type TaskStatus } from "@/server/rbac/projects";
import { ROLES, type Role } from "@/server/rbac/roles";
import type { TenantContext } from "@/server/tenant/context";

import {
  activityFor,
  addMember,
  contextFor,
  expectDomainError,
  outcomes,
  seedOrganization,
  type TestMember,
} from "./support/tenancy";

/**
 * Projects and tasks against real PostgreSQL: the permission matrix, the
 * lifecycle, every cross-tenant and cross-project attempt, and concurrency.
 */

afterAll(async () => {
  await db().$disconnect();
});

const {
  addProjectMember,
  createProject,
  getProject,
  listLeadCandidates,
  listProjectCandidates,
  listProjects,
  removeProjectMember,
  setProjectArchived,
  updateProject,
} = projectService;
const { createTask, getTask, listAssignees, listMyTasks, listTasks, setTaskStatus, updateTask } = taskService;

const projectInput = (leadMemberId: string, overrides: Partial<projectService.ProjectInput> = {}): projectService.ProjectInput => ({
  name: `Project ${randomUUID().slice(0, 8)}`,
  description: "A description",
  status: "ACTIVE",
  startDate: "2026-12-01",
  dueDate: "2027-01-31",
  leadMemberId,
  ...overrides,
});
const taskInput = (overrides: Partial<taskService.TaskInput> = {}): taskService.TaskInput => ({
  title: `Task ${randomUUID().slice(0, 8)}`,
  description: null,
  priority: "MEDIUM",
  dueDate: null,
  assigneeMemberId: null,
  ...overrides,
});

/**
 * An organization with every role, and a project led by the manager with
 * the employee on it. A second manager and employee are not on the project.
 */
async function scenario() {
  const org = await seedOrganization();
  const [otherManager, otherEmployee] = await Promise.all([addMember(org.id, "MANAGER"), addMember(org.id, "EMPLOYEE")]);
  const outsiders = {
    MANAGER: await contextFor(otherManager, org.slug),
    EMPLOYEE: await contextFor(otherEmployee, org.slug),
  };
  const { id: projectId } = await createProject(org.contexts.OWNER, projectInput(org.members.manager.memberId));
  await addProjectMember(org.contexts.OWNER, projectId, org.members.employee.memberId);
  return { org, projectId, outsiders, otherManager, otherEmployee };
}
type Scenario = Awaited<ReturnType<typeof scenario>>;

const projectRow = (id: string) => db().project.findUniqueOrThrow({ where: { id } });
const taskRow = (id: string) => db().task.findUniqueOrThrow({ where: { id } });
const onProject = async (projectId: string) =>
  (await db().projectMember.findMany({ where: { projectId }, select: { memberId: true } })).map((row) => row.memberId).sort();
const projectState = async (organizationId: string) => ({
  projects: await db().project.findMany({ where: { organizationId }, orderBy: { id: "asc" } }),
  members: await db().projectMember.findMany({ where: { organizationId }, orderBy: { id: "asc" } }),
  tasks: await db().task.findMany({ where: { organizationId }, orderBy: { id: "asc" } }),
  activity: await db().activityLog.count({ where: { organizationId } }),
});
const newTask = async (s: Scenario, overrides: Partial<taskService.TaskInput> = {}) =>
  (await createTask(s.org.contexts.OWNER, s.projectId, taskInput(overrides))).id;

describe("creating a project", () => {
  it("owners and admins create projects led by any eligible member; a manager only their own; employees none", async () => {
    const org = await seedOrganization();
    const { owner, admin, manager, employee } = org.members;
    const attempt = (role: Role, lead: TestMember) => outcomes([createProject(org.contexts[role], projectInput(lead.memberId))]);

    for (const role of ["OWNER", "ADMIN"] as const) {
      for (const lead of [owner, admin, manager]) expect(await attempt(role, lead), `${role} -> ${lead.name}`).toEqual(["ok"]);
    }
    expect(await attempt("MANAGER", manager)).toEqual(["ok"]);
    expect(await attempt("MANAGER", admin)).toEqual(["insufficient_role"]);
    expect(await attempt("MANAGER", owner)).toEqual(["insufficient_role"]);
    for (const lead of [owner, manager, employee]) expect(await attempt("EMPLOYEE", lead)).toEqual(["insufficient_role"]);

    expect(await db().project.count({ where: { organizationId: org.id } })).toBe(7);
  });

  it("stores the project, puts its lead on it, and records it without the name", async () => {
    const org = await seedOrganization();
    const input = projectInput(org.members.manager.memberId, { name: "  Head Office Move  ", description: "  " });

    const { id } = await createProject(org.contexts.ADMIN, input);

    expect(await projectRow(id)).toMatchObject({
      organizationId: org.id,
      name: "Head Office Move",
      description: null,
      status: "ACTIVE",
      leadMemberId: org.members.manager.memberId,
      createdByMemberId: org.members.admin.memberId,
      archivedAt: null,
    });
    expect((await projectRow(id)).startDate.toISOString()).toBe("2026-12-01T00:00:00.000Z");
    expect(await onProject(id)).toEqual([org.members.manager.memberId]);
    const entry = (await activityFor(org.id)).at(-1);
    expect(entry).toEqual({
      action: "project.created",
      actorMemberId: org.members.admin.memberId,
      entityType: "project",
      entityId: id,
      metadata: { status: "ACTIVE", leadMemberId: org.members.manager.memberId },
    });
    expect(JSON.stringify(entry)).not.toContain("Head Office");
  });

  it("the lead must be an active manager or above, of this organization", async () => {
    const [org, other] = await Promise.all([seedOrganization(), seedOrganization()]);
    const lead = (memberId: string) => createProject(org.contexts.OWNER, projectInput(memberId));

    await expectDomainError(lead(org.members.employee.memberId), "conflict", "lead_not_eligible");
    await expectDomainError(lead(org.members.suspended.memberId), "conflict", "member_not_active");
    await expectDomainError(lead(org.members.removed.memberId), "conflict", "member_not_active");
    // A member of another organization, a made-up id, and something that is not an id.
    await expectDomainError(lead(other.members.owner.memberId), "not_found", "member_not_found");
    await expectDomainError(lead(randomUUID()), "not_found", "member_not_found");
    await expectDomainError(lead("me"), "not_found", "member_not_found");

    expect(await db().project.count({ where: { organizationId: org.id } })).toBe(0);
  });

  it("refuses invalid input before touching the database", async () => {
    const org = await seedOrganization();
    const lead = org.members.owner.memberId;
    const bad: Partial<projectService.ProjectInput>[] = [
      { name: "" },
      { name: "   " },
      { name: "x".repeat(121) },
      { description: "x".repeat(4001) },
      { name: "Tab\there" },
      { name: "Line\nbreak" },
      { description: "nul\u0000byte" },
      { startDate: "2026-02-30" },
      { startDate: "tomorrow" },
      { dueDate: "2026-11-30" }, // before the start
      { dueDate: "31/01/2027" },
      { status: "ARCHIVED" as never },
    ];
    for (const overrides of bad) {
      await expectDomainError(createProject(org.contexts.OWNER, projectInput(lead, overrides)), "invalid", "invalid_input");
    }
    expect(await db().project.count({ where: { organizationId: org.id } })).toBe(0);
  });

  it("lead candidates: owners and admins may choose any manager or above; a manager only themselves", async () => {
    const org = await seedOrganization();
    const ids = async (role: Role) => (await listLeadCandidates(org.contexts[role])).map((option) => option.memberId).sort();
    const eligible = [org.members.owner, org.members.admin, org.members.manager].map((member) => member.memberId).sort();

    expect(await ids("OWNER")).toEqual(eligible);
    expect(await ids("ADMIN")).toEqual(eligible);
    expect(await ids("MANAGER")).toEqual([org.members.manager.memberId]);
    await expectDomainError(listLeadCandidates(org.contexts.EMPLOYEE), "forbidden", "insufficient_role");
  });
});

describe("who can see a project", () => {
  it("owners and admins see every project; managers and employees only those they are on", async () => {
    const s = await scenario();
    // A second project nobody but its lead (the owner) is on.
    const { id: privateId } = await createProject(s.org.contexts.OWNER, projectInput(s.org.members.owner.memberId));
    const visible = async (context: TenantContext) => (await listProjects(context)).map((project) => project.id).sort();
    const both = [s.projectId, privateId].sort();

    expect(await visible(s.org.contexts.OWNER)).toEqual(both);
    expect(await visible(s.org.contexts.ADMIN)).toEqual(both);
    expect(await visible(s.org.contexts.MANAGER)).toEqual([s.projectId]); // its lead
    expect(await visible(s.org.contexts.EMPLOYEE)).toEqual([s.projectId]); // on it
    expect(await visible(s.outsiders.MANAGER)).toEqual([]);
    expect(await visible(s.outsiders.EMPLOYEE)).toEqual([]);
  });

  it("a project the viewer is not on is not found, exactly like one that does not exist", async () => {
    const s = await scenario();
    const task = await newTask(s);

    for (const context of [s.outsiders.MANAGER, s.outsiders.EMPLOYEE]) {
      const real = await outcomes([
        getProject(context, s.projectId),
        listTasks(context, s.projectId),
        getTask(context, s.projectId, task),
        listAssignees(context, s.projectId),
        listProjectCandidates(context, s.projectId),
      ]);
      const fake = await outcomes([
        getProject(context, randomUUID()),
        listTasks(context, randomUUID()),
        getTask(context, randomUUID(), task),
        listAssignees(context, randomUUID()),
        listProjectCandidates(context, randomUUID()),
      ]);
      expect(real).toEqual(Array(5).fill("project_not_found"));
      expect(fake).toEqual(real);
    }
  });

  it("the detail shows the members and what the viewer may do", async () => {
    const s = await scenario();
    const asEmployee = await getProject(s.org.contexts.EMPLOYEE, s.projectId);
    const asLead = await getProject(s.org.contexts.MANAGER, s.projectId);
    const asOwner = await getProject(s.org.contexts.OWNER, s.projectId);

    expect(asEmployee.lead.memberId).toBe(s.org.members.manager.memberId);
    expect(asEmployee.members.map((member) => [member.memberId, member.isLead]).sort()).toEqual(
      [
        [s.org.members.manager.memberId, true],
        [s.org.members.employee.memberId, false],
      ].sort(),
    );
    expect(asEmployee.access).toEqual({ view: true, edit: false, changeLead: false, manageMembers: false, archive: false, restore: false, manageTasks: false });
    expect(asLead.access).toMatchObject({ edit: true, manageMembers: true, manageTasks: true, changeLead: false, archive: false });
    expect(asOwner.access).toMatchObject({ edit: true, manageMembers: true, manageTasks: true, changeLead: true, archive: true });
  });

  it("filters by status, by name and by archived", async () => {
    const org = await seedOrganization();
    const lead = org.members.owner.memberId;
    const make = (overrides: Partial<projectService.ProjectInput>) => createProject(org.contexts.OWNER, projectInput(lead, overrides));
    const [alpha, beta, gamma] = await Promise.all([
      make({ name: "Alpha Launch", status: "ACTIVE" }),
      make({ name: "Beta launch", status: "PLANNED" }),
      make({ name: "Gamma Audit", status: "ACTIVE" }),
    ]);
    await setProjectArchived(org.contexts.OWNER, gamma.id, true);
    const ids = async (filter: projectService.ProjectFilter) =>
      (await listProjects(org.contexts.OWNER, filter)).map((project) => project.id).sort();

    expect(await ids({})).toEqual([alpha.id, beta.id].sort());
    expect(await ids({ status: "ACTIVE" })).toEqual([alpha.id]);
    expect(await ids({ search: "LAUNCH" })).toEqual([alpha.id, beta.id].sort());
    expect(await ids({ search: "100%_x" })).toEqual([]);
    expect(await ids({ archived: true })).toEqual([gamma.id]);
  });
});

describe("editing a project", () => {
  it("owners, admins and the lead may edit; other members and outsiders may not", async () => {
    const s = await scenario();
    const lead = s.org.members.manager.memberId;
    const edit = (context: TenantContext, name: string) => updateProject(context, s.projectId, projectInput(lead, { name }));

    expect(await outcomes([edit(s.org.contexts.OWNER, "By owner")])).toEqual(["ok"]);
    expect(await outcomes([edit(s.org.contexts.ADMIN, "By admin")])).toEqual(["ok"]);
    expect(await outcomes([edit(s.org.contexts.MANAGER, "By lead")])).toEqual(["ok"]);
    expect(await outcomes([edit(s.org.contexts.EMPLOYEE, "By employee")])).toEqual(["insufficient_role"]);
    expect(await outcomes([edit(s.outsiders.MANAGER, "By outsider")])).toEqual(["project_not_found"]);
    expect(await outcomes([edit(s.outsiders.EMPLOYEE, "By outsider")])).toEqual(["project_not_found"]);

    expect((await projectRow(s.projectId)).name).toBe("By lead");
  });

  it("a manager who is on the project but does not lead it cannot edit it", async () => {
    const s = await scenario();
    await addProjectMember(s.org.contexts.OWNER, s.projectId, s.otherManager.memberId);
    const context = await contextFor(s.otherManager, s.org.slug);

    await expectDomainError(
      updateProject(context, s.projectId, projectInput(s.org.members.manager.memberId, { name: "Hijack" })),
      "forbidden",
      "insufficient_role",
    );
    await expectDomainError(addProjectMember(context, s.projectId, s.otherEmployee.memberId), "forbidden", "insufficient_role");
  });

  it("records which fields changed, not their values; an unchanged save records nothing", async () => {
    const s = await scenario();
    const lead = s.org.members.manager.memberId;
    const current = projectInput(lead, { name: "Stable Name", description: "Stable", status: "ACTIVE" });
    await updateProject(s.org.contexts.OWNER, s.projectId, current);
    const before = (await activityFor(s.org.id)).length;

    await updateProject(s.org.contexts.OWNER, s.projectId, current);
    expect((await activityFor(s.org.id)).length).toBe(before);

    await updateProject(s.org.contexts.OWNER, s.projectId, { ...current, name: "Secret Codename", status: "ON_HOLD", dueDate: null });
    const entry = (await activityFor(s.org.id)).at(-1);
    expect(entry).toMatchObject({ action: "project.updated", entityId: s.projectId, metadata: { fields: ["name", "status", "dueDate"] } });
    expect(JSON.stringify(entry)).not.toContain("Secret Codename");
  });

  it("only owners and admins change the lead; the new lead joins the project and the old one stays on it", async () => {
    const s = await scenario();
    const input = projectInput(s.org.members.admin.memberId, { name: "Same" });
    await updateProject(s.org.contexts.OWNER, s.projectId, projectInput(s.org.members.manager.memberId, { name: "Same" }));

    // The current lead cannot hand the project to someone else, or to an ineligible member.
    await expectDomainError(updateProject(s.org.contexts.MANAGER, s.projectId, input), "forbidden", "insufficient_role");
    await expectDomainError(
      updateProject(s.org.contexts.OWNER, s.projectId, { ...input, leadMemberId: s.org.members.employee.memberId }),
      "conflict",
      "lead_not_eligible",
    );
    expect((await projectRow(s.projectId)).leadMemberId).toBe(s.org.members.manager.memberId);

    await updateProject(s.org.contexts.ADMIN, s.projectId, input);

    expect((await projectRow(s.projectId)).leadMemberId).toBe(s.org.members.admin.memberId);
    expect(await onProject(s.projectId)).toEqual(
      [s.org.members.admin.memberId, s.org.members.manager.memberId, s.org.members.employee.memberId].sort(),
    );
    expect((await activityFor(s.org.id)).at(-1)).toMatchObject({
      action: "project.lead_changed",
      metadata: { fromMemberId: s.org.members.manager.memberId, toMemberId: s.org.members.admin.memberId },
    });
    // The former lead is now an ordinary manager on the project: tasks yes, project settings no.
    expect((await getProject(s.org.contexts.MANAGER, s.projectId)).access).toMatchObject({ edit: false, manageMembers: false, manageTasks: true });
  });
});

describe("archiving", () => {
  it("only owners and admins archive and restore", async () => {
    const s = await scenario();

    for (const context of [s.org.contexts.MANAGER, s.org.contexts.EMPLOYEE]) {
      await expectDomainError(setProjectArchived(context, s.projectId, true), "forbidden", "insufficient_role");
    }
    await expectDomainError(setProjectArchived(s.outsiders.MANAGER, s.projectId, true), "not_found", "project_not_found");
    expect((await projectRow(s.projectId)).archivedAt).toBeNull();

    await setProjectArchived(s.org.contexts.ADMIN, s.projectId, true);
    expect((await projectRow(s.projectId)).archivedAt).toBeInstanceOf(Date);
    await expectDomainError(setProjectArchived(s.org.contexts.ADMIN, s.projectId, true), "conflict", "no_change");
    await expectDomainError(setProjectArchived(s.org.contexts.MANAGER, s.projectId, false), "forbidden", "insufficient_role");

    await setProjectArchived(s.org.contexts.OWNER, s.projectId, false);
    expect((await projectRow(s.projectId)).archivedAt).toBeNull();
    expect((await activityFor(s.org.id)).slice(-2).map((entry) => entry.action)).toEqual(["project.archived", "project.restored"]);
  });

  it("an archived project is read-only for everyone, and keeps everything it had", async () => {
    const s = await scenario();
    const employee = s.org.members.employee.memberId;
    const task = await newTask(s, { assigneeMemberId: employee });
    await setProjectArchived(s.org.contexts.OWNER, s.projectId, true);
    const before = await projectState(s.org.id);
    const lead = s.org.members.manager.memberId;

    for (const context of [s.org.contexts.OWNER, s.org.contexts.ADMIN, s.org.contexts.MANAGER]) {
      const results = await outcomes([
        updateProject(context, s.projectId, projectInput(lead, { name: "Changed" })),
        addProjectMember(context, s.projectId, s.otherEmployee.memberId),
        removeProjectMember(context, s.projectId, employee),
        createTask(context, s.projectId, taskInput()),
        updateTask(context, s.projectId, task, { ...taskInput({ title: "Changed" }), status: "DONE" }),
        setTaskStatus(context, s.projectId, task, "DONE"),
      ]);
      expect(results, context.role).toEqual(Array(6).fill("project_archived"));
    }
    // The assignee cannot move their own task either.
    await expectDomainError(setTaskStatus(s.org.contexts.EMPLOYEE, s.projectId, task, "DONE"), "conflict", "project_archived");
    await expectDomainError(createTask(s.org.contexts.EMPLOYEE, s.projectId, taskInput()), "forbidden", "insufficient_role");

    expect(await projectState(s.org.id)).toEqual(before);
    // Still readable by those who could read it, and absent from "my tasks".
    expect((await getProject(s.org.contexts.EMPLOYEE, s.projectId)).archived).toBe(true);
    expect((await listTasks(s.org.contexts.EMPLOYEE, s.projectId)).map((item) => item.id)).toEqual([task]);
    expect(await listMyTasks(s.org.contexts.EMPLOYEE)).toEqual([]);

    await setProjectArchived(s.org.contexts.OWNER, s.projectId, false);
    await expect(setTaskStatus(s.org.contexts.EMPLOYEE, s.projectId, task, "DONE")).resolves.toBeUndefined();
  });
});

describe("project members", () => {
  it("owners, admins and the lead add and remove members; nobody else", async () => {
    const s = await scenario();
    const target = s.otherEmployee.memberId;

    for (const context of [s.org.contexts.OWNER, s.org.contexts.ADMIN, s.org.contexts.MANAGER]) {
      await addProjectMember(context, s.projectId, target);
      expect(await onProject(s.projectId)).toContain(target);
      await removeProjectMember(context, s.projectId, target);
      expect(await onProject(s.projectId)).not.toContain(target);
    }
    await expectDomainError(addProjectMember(s.org.contexts.EMPLOYEE, s.projectId, target), "forbidden", "insufficient_role");
    await expectDomainError(
      removeProjectMember(s.org.contexts.EMPLOYEE, s.projectId, s.org.members.employee.memberId),
      "forbidden",
      "insufficient_role",
    );
    await expectDomainError(addProjectMember(s.outsiders.MANAGER, s.projectId, target), "not_found", "project_not_found");
  });

  it("only active members of the same organization can be added, and only once", async () => {
    const [s, other] = await Promise.all([scenario(), seedOrganization()]);
    const add = (memberId: string) => addProjectMember(s.org.contexts.OWNER, s.projectId, memberId);
    const before = await onProject(s.projectId);

    await expectDomainError(add(other.members.employee.memberId), "not_found", "member_not_found");
    await expectDomainError(add(other.members.owner.memberId), "not_found", "member_not_found");
    await expectDomainError(add(randomUUID()), "not_found", "member_not_found");
    await expectDomainError(add("not-an-id"), "not_found", "member_not_found");
    await expectDomainError(add(s.org.members.suspended.memberId), "conflict", "member_not_active");
    await expectDomainError(add(s.org.members.removed.memberId), "conflict", "member_not_active");
    await expectDomainError(add(s.org.members.employee.memberId), "conflict", "already_project_member");

    expect(await onProject(s.projectId)).toEqual(before);
  });

  it("removing a member unassigns their tasks on that project only, and says how many", async () => {
    const s = await scenario();
    const employee = s.org.members.employee.memberId;
    const [first, second, kept] = await Promise.all([
      newTask(s, { assigneeMemberId: employee }),
      newTask(s, { assigneeMemberId: employee }),
      newTask(s, { assigneeMemberId: s.org.members.manager.memberId }),
    ]);
    await setTaskStatus(s.org.contexts.OWNER, s.projectId, second, "DONE");
    // The same person on another project, with a task there.
    const { id: otherProject } = await createProject(s.org.contexts.OWNER, projectInput(s.org.members.owner.memberId));
    await addProjectMember(s.org.contexts.OWNER, otherProject, employee);
    const { id: elsewhere } = await createTask(s.org.contexts.OWNER, otherProject, taskInput({ assigneeMemberId: employee }));

    await removeProjectMember(s.org.contexts.MANAGER, s.projectId, employee);

    expect((await taskRow(first)).assigneeMemberId).toBeNull();
    expect(await taskRow(second)).toMatchObject({ assigneeMemberId: null, status: "DONE" });
    expect((await taskRow(kept)).assigneeMemberId).toBe(s.org.members.manager.memberId);
    expect((await taskRow(elsewhere)).assigneeMemberId).toBe(employee);
    expect(await db().task.count({ where: { projectId: s.projectId } })).toBe(3);
    expect((await activityFor(s.org.id)).at(-1)).toEqual({
      action: "project.member_removed",
      actorMemberId: s.org.members.manager.memberId,
      entityType: "project",
      entityId: s.projectId,
      metadata: { memberId: employee, tasksUnassigned: 2 },
    });
    // They can no longer see the project.
    await expectDomainError(getProject(s.org.contexts.EMPLOYEE, s.projectId), "not_found", "project_not_found");
  });

  it("the lead cannot be removed, and someone who is not on the project cannot be removed from it", async () => {
    const s = await scenario();

    await expectDomainError(
      removeProjectMember(s.org.contexts.OWNER, s.projectId, s.org.members.manager.memberId),
      "conflict",
      "project_lead_required",
    );
    await expectDomainError(removeProjectMember(s.org.contexts.OWNER, s.projectId, s.otherEmployee.memberId), "not_found", "member_not_found");
    expect(await onProject(s.projectId)).toContain(s.org.members.manager.memberId);
  });

  it("candidates are active members not yet on the project", async () => {
    const s = await scenario();
    const candidates = (await listProjectCandidates(s.org.contexts.MANAGER, s.projectId)).map((option) => option.memberId);

    expect(candidates).toContain(s.otherEmployee.memberId);
    expect(candidates).toContain(s.org.members.owner.memberId);
    expect(candidates).not.toContain(s.org.members.employee.memberId); // already on it
    expect(candidates).not.toContain(s.org.members.suspended.memberId);
    expect(candidates).not.toContain(s.org.members.removed.memberId);
    await expectDomainError(listProjectCandidates(s.org.contexts.EMPLOYEE, s.projectId), "forbidden", "insufficient_role");
  });
});

describe("tasks", () => {
  it("owners, admins and managers on the project create tasks; employees and outsiders do not", async () => {
    const s = await scenario();
    const create = (context: TenantContext) => outcomes([createTask(context, s.projectId, taskInput())]);

    expect(await create(s.org.contexts.OWNER)).toEqual(["ok"]);
    expect(await create(s.org.contexts.ADMIN)).toEqual(["ok"]);
    expect(await create(s.org.contexts.MANAGER)).toEqual(["ok"]);
    expect(await create(s.org.contexts.EMPLOYEE)).toEqual(["insufficient_role"]);
    expect(await create(s.outsiders.MANAGER)).toEqual(["project_not_found"]);
    expect(await create(s.outsiders.EMPLOYEE)).toEqual(["project_not_found"]);
    expect(await db().task.count({ where: { projectId: s.projectId } })).toBe(3);
  });

  it("stores a task and records it without its title", async () => {
    const s = await scenario();
    const employee = s.org.members.employee.memberId;

    const { id } = await createTask(
      s.org.contexts.MANAGER,
      s.projectId,
      taskInput({ title: "  Confidential Merger Plan ", description: "Details", priority: "URGENT", dueDate: "2026-12-24", assigneeMemberId: employee }),
    );

    expect(await taskRow(id)).toMatchObject({
      organizationId: s.org.id,
      projectId: s.projectId,
      title: "Confidential Merger Plan",
      status: "TODO",
      priority: "URGENT",
      assigneeMemberId: employee,
      createdByMemberId: s.org.members.manager.memberId,
      completedAt: null,
    });
    const entry = (await activityFor(s.org.id)).at(-1);
    expect(entry).toEqual({
      action: "task.created",
      actorMemberId: s.org.members.manager.memberId,
      entityType: "task",
      entityId: id,
      metadata: { projectId: s.projectId, priority: "URGENT", assigneeMemberId: employee },
    });
    expect(JSON.stringify(entry)).not.toContain("Merger");
  });

  it("a task can only be assigned to an active person on its project", async () => {
    const [s, other] = await Promise.all([scenario(), seedOrganization()]);
    const assign = (assigneeMemberId: string) => createTask(s.org.contexts.OWNER, s.projectId, taskInput({ assigneeMemberId }));
    const task = await newTask(s);
    const reassign = (assigneeMemberId: string) =>
      updateTask(s.org.contexts.OWNER, s.projectId, task, { ...taskInput({ title: "T" }), assigneeMemberId, status: "TODO" });

    for (const attempt of [assign, reassign]) {
      // In the organization but not on the project; in another organization; nobody; not an id.
      await expectDomainError(attempt(s.otherEmployee.memberId), "conflict", "assignee_not_on_project");
      await expectDomainError(attempt(s.org.members.owner.memberId), "conflict", "assignee_not_on_project");
      await expectDomainError(attempt(other.members.employee.memberId), "conflict", "assignee_not_on_project");
      await expectDomainError(attempt(randomUUID()), "conflict", "assignee_not_on_project");
      await expectDomainError(attempt("someone"), "conflict", "assignee_not_on_project");
    }
    // On the project, but suspended from the organization since.
    await suspendMember(s.org.contexts.OWNER, s.org.members.employee.memberId);
    await expectDomainError(assign(s.org.members.employee.memberId), "conflict", "member_not_active");

    expect(await db().task.count({ where: { projectId: s.projectId, assigneeMemberId: { not: null } } })).toBe(0);
    expect((await listAssignees(s.org.contexts.OWNER, s.projectId)).map((option) => option.memberId)).toEqual([
      s.org.members.manager.memberId,
    ]);
  });

  it("editing is for those who manage the project's tasks; changes are recorded by field name", async () => {
    const s = await scenario();
    const task = await newTask(s, { title: "Original" });
    const edit = (context: TenantContext) =>
      updateTask(context, s.projectId, task, { ...taskInput({ title: "Edited Title", priority: "HIGH" }), status: "IN_PROGRESS" });

    await expectDomainError(edit(s.org.contexts.EMPLOYEE), "forbidden", "insufficient_role");
    await expectDomainError(edit(s.outsiders.MANAGER), "not_found", "project_not_found");
    expect((await taskRow(task)).title).toBe("Original");

    await edit(s.org.contexts.MANAGER);

    expect(await taskRow(task)).toMatchObject({ title: "Edited Title", priority: "HIGH", status: "IN_PROGRESS" });
    const entries = (await activityFor(s.org.id)).filter((entry) => entry.entityId === task).slice(1);
    expect(entries.map((entry) => [entry.action, entry.metadata])).toEqual([
      ["task.updated", { fields: ["title", "priority"] }],
      ["task.status_changed", { from: "TODO", to: "IN_PROGRESS" }],
    ]);
    expect(JSON.stringify(entries)).not.toContain("Edited Title");
    // Saving the same thing again records nothing.
    const count = (await activityFor(s.org.id)).length;
    await edit(s.org.contexts.MANAGER);
    expect((await activityFor(s.org.id)).length).toBe(count);
  });

  it("an employee moves their own tasks, cannot cancel them, and cannot touch anyone else's", async () => {
    const s = await scenario();
    const employee = s.org.members.employee.memberId;
    const [mine, theirs, unassigned] = await Promise.all([
      newTask(s, { assigneeMemberId: employee }),
      newTask(s, { assigneeMemberId: s.org.members.manager.memberId }),
      newTask(s),
    ]);
    const move = (task: string, status: TaskStatus) => setTaskStatus(s.org.contexts.EMPLOYEE, s.projectId, task, status);

    await move(mine, "IN_PROGRESS");
    await move(mine, "IN_REVIEW");
    await move(mine, "DONE");
    expect((await taskRow(mine)).completedAt).toBeInstanceOf(Date);
    await move(mine, "IN_PROGRESS"); // reopened
    expect(await taskRow(mine)).toMatchObject({ status: "IN_PROGRESS", completedAt: null });

    await expectDomainError(move(mine, "CANCELLED"), "forbidden", "insufficient_role");
    await expectDomainError(move(theirs, "DONE"), "forbidden", "insufficient_role");
    await expectDomainError(move(unassigned, "DONE"), "forbidden", "insufficient_role");
    await expectDomainError(move(mine, "IN_PROGRESS"), "conflict", "no_change");
    await expectDomainError(move(mine, "BLOCKED" as never), "invalid", "invalid_input");

    // A manager cancels it; the employee cannot bring it back.
    await setTaskStatus(s.org.contexts.MANAGER, s.projectId, mine, "CANCELLED");
    await expectDomainError(move(mine, "TODO"), "forbidden", "insufficient_role");
    expect((await taskRow(theirs)).status).toBe("TODO");
    expect((await taskRow(unassigned)).status).toBe("TODO");
  });

  it("an assignee taken off the project can no longer change the task", async () => {
    const s = await scenario();
    const employee = s.org.members.employee.memberId;
    const task = await newTask(s, { assigneeMemberId: employee });
    const stale = s.org.contexts.EMPLOYEE;

    await removeProjectMember(s.org.contexts.OWNER, s.projectId, employee);

    await expectDomainError(setTaskStatus(stale, s.projectId, task, "DONE"), "not_found", "project_not_found");
    expect((await taskRow(task)).status).toBe("TODO");
  });

  it("a task is only reachable through its own project", async () => {
    const s = await scenario();
    const task = await newTask(s);
    const { id: otherProject } = await createProject(s.org.contexts.OWNER, projectInput(s.org.members.owner.memberId));
    const before = await taskRow(task);

    const results = await outcomes([
      getTask(s.org.contexts.OWNER, otherProject, task),
      updateTask(s.org.contexts.OWNER, otherProject, task, { ...taskInput({ title: "Moved" }), status: "DONE" }),
      setTaskStatus(s.org.contexts.OWNER, otherProject, task, "DONE"),
      getTask(s.org.contexts.OWNER, s.projectId, randomUUID()),
      setTaskStatus(s.org.contexts.OWNER, s.projectId, "not-an-id", "DONE"),
    ]);

    expect(results).toEqual(Array(5).fill("task_not_found"));
    expect(await taskRow(task)).toEqual(before);
  });

  it("refuses invalid task input", async () => {
    const s = await scenario();
    const bad: Partial<taskService.TaskInput>[] = [
      { title: "" },
      { title: "x".repeat(201) },
      { description: "x".repeat(4001) },
      { priority: "CRITICAL" as never },
      { dueDate: "2026-13-01" },
    ];
    for (const overrides of bad) {
      await expectDomainError(createTask(s.org.contexts.OWNER, s.projectId, taskInput(overrides)), "invalid", "invalid_input");
    }
    expect(await db().task.count({ where: { projectId: s.projectId } })).toBe(0);
  });

  it("lists and filters tasks, and shows each person their own across projects", async () => {
    const s = await scenario();
    const employee = s.org.members.employee.memberId;
    const manager = s.org.members.manager.memberId;
    const [urgent, review, done] = await Promise.all([
      newTask(s, { title: "Fix urgent outage", priority: "URGENT", assigneeMemberId: employee, dueDate: "2026-12-05" }),
      newTask(s, { title: "Review contract", priority: "LOW", assigneeMemberId: manager }),
      newTask(s, { title: "Outage report", priority: "MEDIUM" }),
    ]);
    await setTaskStatus(s.org.contexts.OWNER, s.projectId, review, "IN_REVIEW");
    await setTaskStatus(s.org.contexts.OWNER, s.projectId, done, "DONE");
    const ids = async (filter: taskService.TaskFilter, context = s.org.contexts.EMPLOYEE) =>
      (await listTasks(context, s.projectId, filter)).map((task) => task.id).sort();

    expect(await ids({})).toEqual([urgent, review, done].sort());
    expect(await ids({ status: "IN_REVIEW" })).toEqual([review]);
    expect(await ids({ priority: "URGENT" })).toEqual([urgent]);
    expect(await ids({ search: "outage" })).toEqual([urgent, done].sort());
    expect(await ids({ assignee: "me" })).toEqual([urgent]);
    expect(await ids({ assignee: manager })).toEqual([review]);
    expect(await ids({ assignee: "unassigned" })).toEqual([done]);
    // Unknown filter values are ignored, never passed to the database.
    expect(await ids({ status: "NOPE" as never, assignee: "'; DROP TABLE tasks;--" })).toEqual([urgent, review, done].sort());

    const mine = await listMyTasks(s.org.contexts.EMPLOYEE);
    expect(mine.map((task) => [task.id, task.mine, task.projectId])).toEqual([[urgent, true, s.projectId]]);
    expect(await listMyTasks(s.outsiders.EMPLOYEE)).toEqual([]);
  });
});

describe("another organization's projects and tasks", () => {
  /** Every exported operation, aimed with a context at a project, task and member id. */
  const operations: Record<
    string,
    (context: TenantContext, ids: { project: string; task: string; member: string }) => Promise<unknown>
  > = {
    // projects.ts
    createProject: (context, ids) => createProject(context, projectInput(ids.member)),
    updateProject: (context, ids) => updateProject(context, ids.project, projectInput(ids.member, { name: "Hijacked" })),
    setProjectArchived: (context, ids) => setProjectArchived(context, ids.project, true),
    addProjectMember: (context, ids) => addProjectMember(context, ids.project, ids.member),
    removeProjectMember: (context, ids) => removeProjectMember(context, ids.project, ids.member),
    listProjects: (context) => listProjects(context),
    getProject: (context, ids) => getProject(context, ids.project),
    listLeadCandidates: (context) => listLeadCandidates(context),
    listProjectCandidates: (context, ids) => listProjectCandidates(context, ids.project),
    // tasks.ts
    createTask: (context, ids) => createTask(context, ids.project, taskInput({ assigneeMemberId: ids.member })),
    updateTask: (context, ids) => updateTask(context, ids.project, ids.task, { ...taskInput({ title: "Hijacked" }), status: "DONE" }),
    setTaskStatus: (context, ids) => setTaskStatus(context, ids.project, ids.task, "DONE"),
    listTasks: (context, ids) => listTasks(context, ids.project),
    getTask: (context, ids) => getTask(context, ids.project, ids.task),
    listMyTasks: (context) => listMyTasks(context, { includeClosed: true }),
    listAssignees: (context, ids) => listAssignees(context, ids.project),
  };

  it("every exported project and task operation is exercised here", () => {
    const exported = [...Object.entries(projectService), ...Object.entries(taskService)]
      .filter(([, value]) => typeof value === "function")
      .map(([name]) => name);
    expect(exported.filter((name) => !(name in operations)), "add these to `operations`").toEqual([]);
    expect(exported.length).toBe(16);
  });

  it.each(ROLES)("attacker %s: nothing of the victim's can be read or changed by naming its ids", async (role) => {
    const [victim, attacker] = await Promise.all([scenario(), scenario()]);
    const victimTask = await newTask(victim, { title: "Victim Secret Task", assigneeMemberId: victim.org.members.employee.memberId });
    const context = attacker.org.contexts[role];
    const ids = { project: victim.projectId, task: victimTask, member: victim.org.members.manager.memberId };
    const before = await projectState(victim.org.id);
    const attackerBefore = await projectState(attacker.org.id);

    const names = Object.keys(operations);
    const settled = await Promise.allSettled(names.map((name) => operations[name]!(context, ids)));

    for (const [index, result] of settled.entries()) {
      const name = names[index]!;
      if (result.status === "rejected") {
        // Refusals are domain errors from the closed list. Never a database error.
        expect(result.reason, name).toBeInstanceOf(DomainError);
        expect(["project_not_found", "member_not_found", "insufficient_role"], `${role} ${name}`).toContain(
          (result.reason as DomainError).reason,
        );
      } else {
        // Whatever succeeded returned the attacker's own data only.
        const serialised = JSON.stringify(result.value ?? null);
        for (const secret of [victim.projectId, victimTask, "Victim Secret Task", ...Object.values(victim.org.members).map((member) => member.email)]) {
          expect(serialised, `${role} ${name}`).not.toContain(secret);
        }
      }
    }
    // Operations that take a project id can never succeed against the victim's.
    for (const name of ["updateProject", "setProjectArchived", "addProjectMember", "removeProjectMember", "getProject", "listProjectCandidates", "createTask", "updateTask", "setTaskStatus", "listTasks", "getTask", "listAssignees"]) {
      expect(settled[names.indexOf(name)]!.status, `${role} ${name}`).toBe("rejected");
    }
    expect(settled[names.indexOf("createProject")]!.status).toBe("rejected"); // a lead from another organization

    expect(await projectState(victim.org.id)).toEqual(before);
    expect(await projectState(attacker.org.id)).toEqual(attackerBefore);
  });

  it("an attacker's own project cannot be pointed at the victim's tasks or people", async () => {
    const [victim, attacker] = await Promise.all([scenario(), scenario()]);
    const victimTask = await newTask(victim);
    const victimMember = victim.org.members.employee.memberId;
    const owner = attacker.org.contexts.OWNER;
    const before = await projectState(victim.org.id);

    const results = await outcomes([
      getTask(owner, attacker.projectId, victimTask),
      updateTask(owner, attacker.projectId, victimTask, { ...taskInput({ title: "Mine now" }), status: "DONE" }),
      setTaskStatus(owner, attacker.projectId, victimTask, "CANCELLED"),
      addProjectMember(owner, attacker.projectId, victimMember),
      removeProjectMember(owner, attacker.projectId, victimMember),
      createTask(owner, attacker.projectId, taskInput({ assigneeMemberId: victimMember })),
      updateProject(owner, attacker.projectId, projectInput(victim.org.members.manager.memberId)),
    ]);

    expect(results).toEqual([
      "task_not_found",
      "task_not_found",
      "task_not_found",
      "member_not_found",
      "member_not_found",
      "assignee_not_on_project",
      "member_not_found",
    ]);
    expect(await projectState(victim.org.id)).toEqual(before);
    expect(await onProject(attacker.projectId)).not.toContain(victimMember);
  });

  it("a user in two organizations cannot carry a project from one into the other", async () => {
    const [a, b] = await Promise.all([scenario(), scenario()]);
    // The owner of A is also an admin in B.
    await addMember(b.org.id, "ADMIN", "ACTIVE", a.org.members.owner);
    const inB = await contextFor(a.org.members.owner, b.org.slug);

    await expectDomainError(getProject(inB, a.projectId), "not_found", "project_not_found");
    await expectDomainError(createTask(inB, a.projectId, taskInput()), "not_found", "project_not_found");
    // Their member id in A is not a member id in B.
    await expectDomainError(addProjectMember(inB, b.projectId, a.org.members.owner.memberId), "not_found", "member_not_found");
    await expect(getProject(inB, b.projectId)).resolves.toMatchObject({ id: b.projectId });
  });
});

describe("authorization follows the database, not the context", () => {
  it("a demoted admin and a demoted lead lose their powers at once", async () => {
    const s = await scenario();
    const staleAdmin = s.org.contexts.ADMIN;
    const staleLead = s.org.contexts.MANAGER;
    const lead = s.org.members.manager.memberId;
    await changeMemberRole(s.org.contexts.OWNER, s.org.members.admin.memberId, "EMPLOYEE");
    await changeMemberRole(s.org.contexts.OWNER, lead, "EMPLOYEE");

    // The former admin is not on the project: to them it no longer exists.
    await expectDomainError(updateProject(staleAdmin, s.projectId, projectInput(lead)), "not_found", "project_not_found");
    await expectDomainError(createProject(staleAdmin, projectInput(lead)), "forbidden", "insufficient_role");
    // The former manager still leads it in name, with an employee's powers.
    const results = await outcomes([
      updateProject(staleLead, s.projectId, projectInput(lead, { name: "Still mine?" })),
      addProjectMember(staleLead, s.projectId, s.otherEmployee.memberId),
      createTask(staleLead, s.projectId, taskInput()),
      setProjectArchived(staleLead, s.projectId, true),
    ]);
    expect(results).toEqual(Array(4).fill("insufficient_role"));
  });

  it("a suspended or removed member can do nothing with a context obtained earlier", async () => {
    const s = await scenario();
    const task = await newTask(s, { assigneeMemberId: s.org.members.employee.memberId });
    const staleEmployee = s.org.contexts.EMPLOYEE;
    const staleLead = s.org.contexts.MANAGER;
    await suspendMember(s.org.contexts.OWNER, s.org.members.employee.memberId);
    await removeMember(s.org.contexts.OWNER, s.org.members.manager.memberId);

    await expectDomainError(setTaskStatus(staleEmployee, s.projectId, task, "DONE"), "not_found", "organization_not_found");
    await expectDomainError(createTask(staleLead, s.projectId, taskInput()), "not_found", "organization_not_found");
    expect((await taskRow(task)).status).toBe("TODO");
  });

  it("a forged context is refused by every operation", async () => {
    const s = await scenario();
    const forged = { ...s.org.contexts.EMPLOYEE, role: "OWNER" } as TenantContext;

    await expect(listProjects(forged)).rejects.toThrow(TypeError);
    await expect(getProject(forged, s.projectId)).rejects.toThrow(TypeError);
    await expect(createProject(forged, projectInput(s.org.members.owner.memberId))).rejects.toThrow(TypeError);
    await expect(createTask(forged, s.projectId, taskInput())).rejects.toThrow(TypeError);
    await expect(listMyTasks(forged)).rejects.toThrow(TypeError);
  });
});

describe("a project lead who stops being an active member", () => {
  it.each([
    ["suspended", suspendMember, "SUSPENDED"],
    ["removed", removeMember, "REMOVED"],
  ] as const)("when the lead is %s, their projects pass to whoever did it, in the same transaction", async (_label, act, status) => {
    const s = await scenario();
    const lead = s.org.members.manager.memberId;
    const admin = s.org.members.admin.memberId;
    // A second project led by the same person, archived.
    const { id: archived } = await createProject(s.org.contexts.OWNER, projectInput(lead));
    await setProjectArchived(s.org.contexts.OWNER, archived, true);
    const task = await newTask(s, { assigneeMemberId: lead });

    await act(s.org.contexts.ADMIN, lead);

    expect((await db().organizationMember.findUniqueOrThrow({ where: { id: lead } })).status).toBe(status);
    for (const projectId of [s.projectId, archived]) {
      expect((await projectRow(projectId)).leadMemberId).toBe(admin);
      // The new lead is on the project. A suspended former lead stays on it
      // (suspension is temporary); a removed one is taken off.
      expect(await onProject(projectId)).toContain(admin);
      expect((await onProject(projectId)).includes(lead)).toBe(status === "SUSPENDED");
    }
    expect((await projectRow(archived)).archivedAt).toBeInstanceOf(Date);
    // A suspended person's tasks wait for them; a removed person's are unassigned.
    expect((await taskRow(task)).assigneeMemberId).toBe(status === "SUSPENDED" ? lead : null);
    const handovers = (await activityFor(s.org.id)).filter((entry) => entry.action === "project.lead_changed");
    expect(handovers.map((entry) => [entry.entityId, entry.actorMemberId, entry.metadata]).sort()).toEqual(
      [s.projectId, archived].map((projectId) => [projectId, admin, { fromMemberId: lead, toMemberId: admin }]).sort(),
    );
    // The admin now leads it, with a lead's access.
    expect((await getProject(s.org.contexts.ADMIN, s.projectId)).lead.memberId).toBe(admin);
  });

  it("someone removed from the organization is taken off every project, and their tasks are unassigned", async () => {
    const s = await scenario();
    const employee = s.org.members.employee.memberId;
    const { id: second } = await createProject(s.org.contexts.OWNER, projectInput(s.org.members.owner.memberId));
    await addProjectMember(s.org.contexts.OWNER, second, employee);
    const [first, other, elsewhere] = await Promise.all([
      newTask(s, { assigneeMemberId: employee }),
      newTask(s, { assigneeMemberId: s.org.members.manager.memberId }),
      createTask(s.org.contexts.OWNER, second, taskInput({ assigneeMemberId: employee })).then((task) => task.id),
    ]);

    await removeMember(s.org.contexts.ADMIN, employee);

    expect(await db().projectMember.count({ where: { organizationId: s.org.id, memberId: employee } })).toBe(0);
    expect((await taskRow(first)).assigneeMemberId).toBeNull();
    expect((await taskRow(elsewhere)).assigneeMemberId).toBeNull();
    expect((await taskRow(other)).assigneeMemberId).toBe(s.org.members.manager.memberId);
    expect(await db().task.count({ where: { organizationId: s.org.id } })).toBe(3);
    const removals = (await activityFor(s.org.id)).filter((entry) => entry.action === "project.member_removed");
    expect(removals.map((entry) => [entry.entityId, entry.actorMemberId, entry.metadata]).sort()).toEqual(
      [s.projectId, second].map((id) => [id, s.org.members.admin.memberId, { memberId: employee, tasksUnassigned: 1 }]).sort(),
    );
  });

  it("someone who leaves is taken off their projects too", async () => {
    const s = await scenario();
    const employee = s.org.members.employee.memberId;
    const task = await newTask(s, { assigneeMemberId: employee });

    await leaveOrganization(s.org.contexts.EMPLOYEE);

    expect(await onProject(s.projectId)).not.toContain(employee);
    expect((await taskRow(task)).assigneeMemberId).toBeNull();
  });

  it("a removed member who is invited back does not regain the projects they were on", async () => {
    const s = await scenario();
    const former = s.org.members.admin;
    await addProjectMember(s.org.contexts.OWNER, s.projectId, former.memberId);
    await removeMember(s.org.contexts.OWNER, former.memberId);

    // Back in the organization as an employee, as an accepted invitation would leave them.
    await db().organizationMember.update({
      where: { id: former.memberId },
      data: { status: "ACTIVE", role: "EMPLOYEE", removedAt: null },
    });
    const back = await contextFor(former, s.org.slug);

    expect(await listProjects(back)).toEqual([]);
    await expectDomainError(getProject(back, s.projectId), "not_found", "project_not_found");
    expect(await listMyTasks(back, { includeClosed: true })).toEqual([]);
  });

  it("a lead cannot leave the organization until someone else leads their projects", async () => {
    const s = await scenario();
    const lead = s.org.members.manager.memberId;

    await expectDomainError(leaveOrganization(s.org.contexts.MANAGER), "conflict", "leads_projects");
    expect((await db().organizationMember.findUniqueOrThrow({ where: { id: lead } })).status).toBe("ACTIVE");

    await updateProject(s.org.contexts.OWNER, s.projectId, projectInput(s.org.members.owner.memberId));
    await expect(leaveOrganization(await contextFor(s.org.members.manager, s.org.slug))).resolves.toBeUndefined();
    expect((await projectRow(s.projectId)).leadMemberId).toBe(s.org.members.owner.memberId);
  });

  it("someone on projects who leads none is suspended and reactivated with nothing changed", async () => {
    const s = await scenario();
    const before = await projectState(s.org.id);

    await suspendMember(s.org.contexts.OWNER, s.org.members.employee.memberId);
    await reactivateMember(s.org.contexts.OWNER, s.org.members.employee.memberId);

    const after = await projectState(s.org.id);
    expect(after.projects).toEqual(before.projects);
    expect(after.members).toEqual(before.members);
  });

  it("a suspended former lead cannot be made lead again until reactivated", async () => {
    const s = await scenario();
    const lead = s.org.members.manager.memberId;
    await suspendMember(s.org.contexts.OWNER, lead);

    await expectDomainError(updateProject(s.org.contexts.OWNER, s.projectId, projectInput(lead)), "conflict", "member_not_active");
    await reactivateMember(s.org.contexts.OWNER, lead);
    await expect(updateProject(s.org.contexts.OWNER, s.projectId, projectInput(lead))).resolves.toBeUndefined();
    expect((await projectRow(s.projectId)).leadMemberId).toBe(lead);
  });

  it("suspending someone while projects are being created with them as lead never leaves an inactive lead", async () => {
    for (let round = 0; round < 5; round++) {
      const org = await seedOrganization();
      const lead = org.members.manager.memberId;

      const results = await outcomes([
        createProject(org.contexts.OWNER, projectInput(lead)),
        createProject(org.contexts.MANAGER, projectInput(lead)),
        suspendMember(org.contexts.ADMIN, lead),
        createProject(org.contexts.OWNER, projectInput(lead)),
      ]);

      // The suspension always succeeds. Each creation either came first (and
      // was handed to the admin) or came after and was refused.
      expect(results[2], `round ${round}: ${results}`).toBe("ok");
      for (const result of [results[0], results[1], results[3]]) {
        expect(["ok", "member_not_active", "organization_not_found"], `round ${round}: ${results}`).toContain(result);
      }
      const projects = await db().project.findMany({
        where: { organizationId: org.id },
        select: { lead: { select: { status: true, id: true } }, members: { select: { memberId: true } }, leadMemberId: true },
      });
      for (const project of projects) {
        expect(project.lead.status, `round ${round}`).toBe("ACTIVE");
        expect(project.members.map((member) => member.memberId)).toContain(project.leadMemberId);
      }
    }
  }, 60_000);

  it("the database refuses what the services prevent: a lead suspended behind their back", async () => {
    const s = await scenario();
    const lead = s.org.members.manager.memberId;

    // Straight to the table, as a bug or a careless script would.
    await expect(db().organizationMember.update({ where: { id: lead }, data: { status: "SUSPENDED" } })).rejects.toThrow();
    await expect(
      db().projectMember.delete({
        where: { organizationId_projectId_memberId: { organizationId: s.org.id, projectId: s.projectId, memberId: lead } },
      }),
    ).rejects.toThrow();

    expect((await db().organizationMember.findUniqueOrThrow({ where: { id: lead } })).status).toBe("ACTIVE");
    expect(await onProject(s.projectId)).toContain(lead);
  });
});

describe("concurrency", () => {
  it("adding the same person many times at once puts them on the project once", async () => {
    const s = await scenario();
    const target = s.otherEmployee.memberId;

    const results = await outcomes(
      Array.from({ length: 8 }, (_, index) =>
        addProjectMember(s.org.contexts[index % 2 === 0 ? "OWNER" : "MANAGER"], s.projectId, target),
      ),
    );

    expect(results.filter((result) => result === "ok"), String(results)).toHaveLength(1);
    expect(results.filter((result) => result !== "ok")).toEqual(Array(7).fill("already_project_member"));
    expect(await db().projectMember.count({ where: { projectId: s.projectId, memberId: target } })).toBe(1);
  });

  it("removing someone while a task is being assigned to them never leaves it with someone off the project", async () => {
    for (let round = 0; round < 6; round++) {
      const s = await scenario();
      const employee = s.org.members.employee.memberId;
      const task = await newTask(s);

      const [assign, remove] = await outcomes([
        updateTask(s.org.contexts.MANAGER, s.projectId, task, { ...taskInput({ title: "T" }), assigneeMemberId: employee, status: "TODO" }),
        removeProjectMember(s.org.contexts.OWNER, s.projectId, employee),
      ]);

      // Removal always succeeds. The assignment either happened first (and
      // was undone by the removal) or came second and was refused.
      expect(remove, `round ${round}`).toBe("ok");
      expect(["ok", "assignee_not_on_project"], `round ${round}: ${assign}`).toContain(assign);
      expect((await taskRow(task)).assigneeMemberId).toBeNull();
      expect(await onProject(s.projectId)).not.toContain(employee);
    }
  }, 60_000);

  it("archiving while tasks are being created: each task is either in before, or refused", async () => {
    const s = await scenario();

    const results = await outcomes([
      ...Array.from({ length: 6 }, () => createTask(s.org.contexts.MANAGER, s.projectId, taskInput())),
      setProjectArchived(s.org.contexts.OWNER, s.projectId, true),
      ...Array.from({ length: 6 }, () => createTask(s.org.contexts.ADMIN, s.projectId, taskInput())),
    ]);

    expect(results[6]).toBe("ok");
    const created = results.filter((result) => result === "ok").length - 1;
    expect(results.filter((result) => result !== "ok").every((result) => result === "project_archived")).toBe(true);
    expect(await db().task.count({ where: { projectId: s.projectId } })).toBe(created);
    // Nothing was written after the archive entry.
    const trail = (await activityFor(s.org.id)).map((entry) => entry.action);
    expect(trail.slice(trail.lastIndexOf("project.archived") + 1)).toEqual([]);
  });

  it("simultaneous status changes leave one status and a history that follows from itself", async () => {
    const s = await scenario();
    const task = await newTask(s);
    const targets = TASK_STATUSES.filter((status) => status !== "TODO");

    const results = await outcomes(targets.map((status) => setTaskStatus(s.org.contexts.OWNER, s.projectId, task, status)));

    expect(results).toEqual(Array(targets.length).fill("ok"));
    const history = (await activityFor(s.org.id))
      .filter((entry) => entry.action === "task.status_changed" && entry.entityId === task)
      .map((entry) => entry.metadata as { from: TaskStatus; to: TaskStatus });
    expect(history).toHaveLength(targets.length);
    // Each change starts where the previous one ended: none was lost or applied to stale state.
    expect(history[0]!.from).toBe("TODO");
    for (let index = 1; index < history.length; index++) expect(history[index]!.from).toBe(history[index - 1]!.to);
    const row = await taskRow(task);
    expect(row.status).toBe(history.at(-1)!.to);
    expect(row.completedAt !== null).toBe(row.status === "DONE");
  });

  it("two people creating a project at once both succeed, each on their own", async () => {
    const org = await seedOrganization();
    const results = await outcomes([
      createProject(org.contexts.OWNER, projectInput(org.members.owner.memberId)),
      createProject(org.contexts.ADMIN, projectInput(org.members.admin.memberId)),
      createProject(org.contexts.MANAGER, projectInput(org.members.manager.memberId)),
    ]);
    expect(results).toEqual(["ok", "ok", "ok"]);
    const projects = await db().project.findMany({ where: { organizationId: org.id }, include: { members: true } });
    expect(projects.every((project) => project.members.length === 1 && project.members[0]!.memberId === project.leadMemberId)).toBe(true);
  });
});

describe("invariants and failures", () => {
  it("after everything in this file, every project's lead is on the project", async () => {
    const violations = await db().$queryRaw<{ id: string }[]>`
      SELECT p.id FROM projects p
       WHERE NOT EXISTS (SELECT 1 FROM project_members m
                          WHERE m.organization_id = p.organization_id AND m.project_id = p.id AND m.member_id = p.lead_member_id)`;
    expect(violations).toEqual([]);
  });

  it("no task is assigned to someone outside its organization or off its project", async () => {
    const violations = await db().$queryRaw<{ id: string }[]>`
      SELECT t.id FROM tasks t
       WHERE t.assignee_member_id IS NOT NULL
         AND NOT EXISTS (SELECT 1 FROM project_members m
                           JOIN organization_members o ON o.id = m.member_id AND o.organization_id = t.organization_id
                          WHERE m.project_id = t.project_id AND m.member_id = t.assignee_member_id)`;
    expect(violations).toEqual([]);
  });

  it("every refusal is a DomainError with a reason from the closed list, and no database detail", async () => {
    const s = await scenario();
    const failures = await Promise.allSettled([
      getProject(s.outsiders.EMPLOYEE, s.projectId),
      createProject(s.org.contexts.EMPLOYEE, projectInput(s.org.members.owner.memberId)),
      addProjectMember(s.org.contexts.OWNER, s.projectId, "x' OR '1'='1"),
      createTask(s.org.contexts.OWNER, s.projectId, taskInput({ assigneeMemberId: "x' OR '1'='1" })),
      setTaskStatus(s.org.contexts.OWNER, s.projectId, "00000000-0000-0000-0000-00000000000", "DONE"),
      getProject(s.org.contexts.OWNER, "../../etc/passwd"),
      createProject(s.org.contexts.OWNER, projectInput(s.org.members.owner.memberId, { name: "\u0000" })),
    ]);

    for (const [index, failure] of failures.entries()) {
      expect(failure.status, `case ${index}`).toBe("rejected");
      const error = (failure as PromiseRejectedResult).reason as DomainError;
      expect(error, `case ${index}`).toBeInstanceOf(DomainError);
      expect(domainErrorReasons).toContain(error.reason);
      expect(error.message).toMatch(/^(not_found|forbidden|conflict|invalid): [a-z_]+$/);
    }
  });
});
