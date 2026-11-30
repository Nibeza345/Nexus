import { describe, expect, it } from "vitest";

import {
  canChangeTaskStatus,
  canChooseProjectLead,
  canCreateProject,
  canLeadProject,
  isOpenTask,
  projectAccess,
  seesAllProjects,
  TASK_STATUSES,
  type ProjectAccess,
  type ProjectRelation,
} from "./projects";
import { ROLES, type Role } from "./roles";

const relation = (role: Role, standing: "lead" | "member" | "none", archived = false): ProjectRelation => ({
  role,
  isLead: standing === "lead",
  isMember: standing !== "none",
  archived,
});

const none: ProjectAccess = {
  view: false,
  edit: false,
  changeLead: false,
  manageMembers: false,
  archive: false,
  restore: false,
  manageTasks: false,
};
const everything: ProjectAccess = { ...none, view: true, edit: true, changeLead: true, manageMembers: true, archive: true, manageTasks: true };

describe("organization-level rules", () => {
  it("who may create a project, lead one, choose a lead, and see every project", () => {
    const table = ROLES.map((role) => [role, canCreateProject(role), canLeadProject(role), canChooseProjectLead(role), seesAllProjects(role)]);
    expect(table).toEqual([
      ["OWNER", true, true, true, true],
      ["ADMIN", true, true, true, true],
      ["MANAGER", true, true, false, false],
      ["EMPLOYEE", false, false, false, false],
    ]);
  });
});

describe("projectAccess: the whole matrix", () => {
  // Every combination of role and standing, stated explicitly.
  const expected: Record<Role, Record<"lead" | "member" | "none", ProjectAccess>> = {
    OWNER: { lead: everything, member: everything, none: everything },
    ADMIN: { lead: everything, member: everything, none: everything },
    MANAGER: {
      lead: { ...none, view: true, edit: true, manageMembers: true, manageTasks: true },
      member: { ...none, view: true, manageTasks: true },
      none,
    },
    EMPLOYEE: {
      // An employee recorded as lead gains nothing from it.
      lead: { ...none, view: true },
      member: { ...none, view: true },
      none,
    },
  };

  for (const role of ROLES) {
    for (const standing of ["lead", "member", "none"] as const) {
      it(`${role}, ${standing}`, () => {
        expect(projectAccess(relation(role, standing))).toEqual(expected[role][standing]);
      });
    }
  }

  it("an archived project is read-only for everyone; only owners and admins can restore it", () => {
    for (const role of ROLES) {
      for (const standing of ["lead", "member", "none"] as const) {
        const access = projectAccess(relation(role, standing, true));
        const admin = role === "OWNER" || role === "ADMIN";
        expect(access, `${role} ${standing}`).toEqual({
          ...none,
          view: expected[role][standing].view,
          restore: admin,
        });
      }
    }
  });

  it("nobody outside a project sees it unless they administer the organization", () => {
    expect(projectAccess(relation("MANAGER", "none")).view).toBe(false);
    expect(projectAccess(relation("EMPLOYEE", "none")).view).toBe(false);
  });

  it("only owners and admins change the lead or archive, whatever their standing", () => {
    for (const role of ROLES) {
      for (const standing of ["lead", "member", "none"] as const) {
        const access = projectAccess(relation(role, standing));
        const admin = role === "OWNER" || role === "ADMIN";
        expect([access.changeLead, access.archive], `${role} ${standing}`).toEqual([admin, admin]);
      }
    }
  });
});

describe("canChangeTaskStatus", () => {
  const decide = (role: Role, standing: "lead" | "member" | "none", isAssignee: boolean, from: string, to: string, archived = false) =>
    canChangeTaskStatus({
      relation: relation(role, standing, archived),
      isAssignee,
      from: from as (typeof TASK_STATUSES)[number],
      to: to as (typeof TASK_STATUSES)[number],
    });

  it("whoever manages tasks may set any status, assigned or not", () => {
    for (const from of TASK_STATUSES) {
      for (const to of TASK_STATUSES) {
        expect(decide("OWNER", "none", false, from, to)).toBe(true);
        expect(decide("ADMIN", "none", false, from, to)).toBe(true);
        expect(decide("MANAGER", "member", false, from, to)).toBe(true);
      }
    }
  });

  it("an employee may move their own task between working statuses and done, and nothing else", () => {
    for (const from of TASK_STATUSES) {
      for (const to of TASK_STATUSES) {
        const allowed = from !== "CANCELLED" && to !== "CANCELLED";
        expect(decide("EMPLOYEE", "member", true, from, to), `${from} -> ${to}`).toBe(allowed);
      }
    }
  });

  it("an employee cannot touch a task that is not assigned to them", () => {
    expect(decide("EMPLOYEE", "member", false, "TODO", "DONE")).toBe(false);
  });

  it("an assignee who is no longer on the project cannot change it", () => {
    expect(decide("EMPLOYEE", "none", true, "TODO", "DONE")).toBe(false);
    expect(decide("MANAGER", "none", true, "TODO", "DONE")).toBe(false);
  });

  it("nothing changes in an archived project", () => {
    for (const role of ROLES) {
      expect(decide(role, "lead", true, "TODO", "DONE", true), role).toBe(false);
    }
  });
});

describe("open tasks", () => {
  it("done and cancelled are closed; the rest are open", () => {
    expect(TASK_STATUSES.filter(isOpenTask)).toEqual(["TODO", "IN_PROGRESS", "IN_REVIEW"]);
  });
});
