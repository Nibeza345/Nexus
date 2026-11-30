import { describe, expect, it } from "vitest";

import { activityActions, parseActivityMetadata } from "./activity";

const MEMBER_ID = "0193a5e2-7c1b-7d4e-9f3a-2b6c8d0e1f42";

describe("parseActivityMetadata", () => {
  it("accepts well-formed metadata for each action", () => {
    expect(parseActivityMetadata("organization.created", { name: "Acme", slug: "acme" })).toEqual({
      name: "Acme",
      slug: "acme",
    });
    expect(parseActivityMetadata("organization.updated", { fields: ["name", "timezone"] })).toEqual({
      fields: ["name", "timezone"],
    });
    expect(parseActivityMetadata("organization.deleted", { pendingInvitationsRevoked: 2 })).toEqual({
      pendingInvitationsRevoked: 2,
    });
    expect(parseActivityMetadata("invitation.created", { role: "MANAGER" })).toEqual({ role: "MANAGER" });
    expect(parseActivityMetadata("invitation.resent", { role: "MANAGER", sendCount: 2 })).toEqual({
      role: "MANAGER",
      sendCount: 2,
    });
    expect(parseActivityMetadata("invitation.revoked", { reason: "revoked_by_member" })).toEqual({
      reason: "revoked_by_member",
    });
    expect(parseActivityMetadata("invitation.accepted", { role: "EMPLOYEE", outcome: "joined" })).toEqual({
      role: "EMPLOYEE",
      outcome: "joined",
    });
    expect(parseActivityMetadata("invitation.declined", {})).toEqual({});
    expect(parseActivityMetadata("invitation.expired", {})).toEqual({});
    expect(parseActivityMetadata("member.role_changed", { from: "EMPLOYEE", to: "MANAGER" })).toEqual({
      from: "EMPLOYEE",
      to: "MANAGER",
    });
    for (const action of ["member.suspended", "member.reactivated", "member.removed", "member.left"] as const) {
      expect(parseActivityMetadata(action, { role: "ADMIN" })).toEqual({ role: "ADMIN" });
    }
    expect(
      parseActivityMetadata("ownership.transferred", {
        previousOwnerMemberId: MEMBER_ID,
        previousOwnerNewRole: "ADMIN",
        newOwnerPreviousRole: "MANAGER",
      }),
    ).toMatchObject({ previousOwnerMemberId: MEMBER_ID });
  });

  it("rejects keys that are not declared for the action", () => {
    expect(() =>
      parseActivityMetadata("member.role_changed", { from: "EMPLOYEE", to: "MANAGER", note: "hi" }),
    ).toThrow();
    expect(() =>
      parseActivityMetadata("organization.deleted", { pendingInvitationsRevoked: 0, reason: "because" }),
    ).toThrow();
    // An invitation entry can never carry the address, the token or its hash.
    for (const extra of [{ email: "a@b.test" }, { tokenHash: "abc" }, { token: "abc" }, { invitedEmail: "a@b.test" }]) {
      expect(() => parseActivityMetadata("invitation.created", { role: "MANAGER", ...extra })).toThrow();
    }
    expect(() => parseActivityMetadata("invitation.resent", { role: "MANAGER", sendCount: 6 })).toThrow();
    expect(() =>
      parseActivityMetadata("organization.updated", { fields: ["name"], before: { name: "Old" } }),
    ).toThrow();
  });

  it("rejects values outside the declared sets", () => {
    expect(() => parseActivityMetadata("member.role_changed", { from: "EMPLOYEE", to: "SUPERADMIN" })).toThrow();
    expect(() => parseActivityMetadata("organization.updated", { fields: ["slug"] })).toThrow();
    expect(() => parseActivityMetadata("organization.updated", { fields: [] })).toThrow();
    expect(() =>
      parseActivityMetadata("ownership.transferred", {
        previousOwnerMemberId: "not-a-uuid",
        previousOwnerNewRole: "ADMIN",
        newOwnerPreviousRole: "MANAGER",
      }),
    ).toThrow();
  });

  it.each([
    "password",
    "newPassword",
    "passwordHash",
    "token",
    "resetToken",
    "sessionToken",
    "secret",
    "AUTH_SECRET",
    "cookie",
    "authorization",
    "hash",
    "credentials",
    "otp",
  ])("refuses the sensitive key %j even before schema validation", (key) => {
    expect(() =>
      parseActivityMetadata("member.suspended", { role: "ADMIN", [key]: "value" }),
    ).toThrow(/sensitive key/);
  });

  it("finds sensitive keys nested in objects and arrays", () => {
    expect(() =>
      parseActivityMetadata("organization.updated", {
        fields: ["name"],
        details: [{ ok: 1 }, { inner: { apiToken: "x" } }],
      }),
    ).toThrow(/sensitive key "metadata\.details\[1\]\.inner\.apiToken"/);
  });

  it("the error names the key but never echoes its value", () => {
    try {
      parseActivityMetadata("member.suspended", { role: "ADMIN", password: "hunter2-secret-value" });
      expect.unreachable();
    } catch (error) {
      expect((error as Error).message).not.toContain("hunter2-secret-value");
    }
  });

  it("project and task entries hold ids and field names, never names, titles or descriptions", () => {
    const id = "018f2b6c-7a10-7000-8000-000000000001";
    expect(parseActivityMetadata("project.updated", { fields: ["name", "status"] })).toEqual({ fields: ["name", "status"] });
    expect(parseActivityMetadata("task.assigned", { assigneeMemberId: null })).toEqual({ assigneeMemberId: null });
    expect(parseActivityMetadata("task.status_changed", { from: "TODO", to: "DONE" })).toEqual({ from: "TODO", to: "DONE" });

    expect(() => parseActivityMetadata("project.created", { status: "ACTIVE", leadMemberId: id, name: "Secret" })).toThrow();
    expect(() => parseActivityMetadata("project.updated", { fields: ["name"], name: "Secret" })).toThrow();
    expect(() => parseActivityMetadata("project.updated", { fields: ["leadMemberId"] })).toThrow();
    expect(() => parseActivityMetadata("task.created", { projectId: id, priority: "HIGH", assigneeMemberId: null, title: "Secret" })).toThrow();
    expect(() => parseActivityMetadata("task.updated", { fields: ["title"], description: "Secret" })).toThrow();
    expect(() => parseActivityMetadata("task.status_changed", { from: "TODO", to: "ARCHIVED" })).toThrow();
    expect(() => parseActivityMetadata("project.member_removed", { memberId: id, tasksUnassigned: -1 })).toThrow();
  });

  it("department and employee entries hold ids, reasons and field names; never a job title", () => {
    const id = "018f2b6c-7a10-7000-8000-000000000001";
    expect(parseActivityMetadata("department.created", { name: "Finance" })).toEqual({ name: "Finance" });
    expect(parseActivityMetadata("department.manager_changed", { fromMemberId: id, toMemberId: null, reason: "member_suspended" })).toEqual({
      fromMemberId: id,
      toMemberId: null,
      reason: "member_suspended",
    });
    expect(parseActivityMetadata("employee.department_changed", { fromDepartmentId: null, toDepartmentId: id, reason: "assigned" })).toBeDefined();
    expect(parseActivityMetadata("employee.profile_updated", { fields: ["jobTitle"] })).toEqual({ fields: ["jobTitle"] });

    expect(() => parseActivityMetadata("employee.profile_updated", { fields: ["jobTitle"], jobTitle: "Chief Secret Officer" })).toThrow();
    expect(() => parseActivityMetadata("employee.profile_updated", { fields: ["role"] })).toThrow();
    expect(() => parseActivityMetadata("employee.department_changed", { fromDepartmentId: null, toDepartmentId: id, reason: "promoted" })).toThrow();
    expect(() => parseActivityMetadata("department.manager_changed", { fromMemberId: null, toMemberId: id, reason: "assigned", email: "a@b.c" })).toThrow();
    expect(() => parseActivityMetadata("department.created", { name: "x".repeat(81) })).toThrow();
    expect(() => parseActivityMetadata("department.updated", { fields: ["manager"] })).toThrow();
  });

  it("covers the actions this milestone writes", () => {
    expect([...activityActions].sort()).toEqual(
      [
        "department.archived",
        "department.created",
        "department.deleted",
        "department.manager_changed",
        "department.restored",
        "department.updated",
        "employee.department_changed",
        "employee.profile_updated",
        "invitation.accepted",
        "invitation.created",
        "invitation.declined",
        "invitation.expired",
        "invitation.resent",
        "invitation.revoked",
        "member.left",
        "member.reactivated",
        "member.removed",
        "member.role_changed",
        "member.suspended",
        "organization.created",
        "organization.deleted",
        "organization.updated",
        "ownership.transferred",
        "project.archived",
        "project.created",
        "project.lead_changed",
        "project.member_added",
        "project.member_removed",
        "project.restored",
        "project.updated",
        "task.assigned",
        "task.created",
        "task.status_changed",
        "task.updated",
      ].sort(),
    );
  });
});
