import { describe, expect, it } from "vitest";

import { activityActions } from "@/server/audit/activity";
import { can } from "@/server/rbac/permissions";
import { ROLES } from "@/server/rbac/roles";

import { actionsInCategory, actionsMatching, ACTIVITY_CATEGORIES, activityDefinitions, describeActivity, referencedMemberIds } from "../activity/describe";
import {
  BODY_MAX,
  categoryOf,
  clip,
  isOptionalCategory,
  NOTIFICATION_CATEGORIES,
  NOTIFICATION_TYPES,
  notificationDefinitions,
  OPTIONAL_CATEGORIES,
  parseNotificationMetadata,
  quoted,
  readNotificationMetadata,
  TITLE_MAX,
  unavailableText,
} from "./types";

const ID = "0193a5e2-7c1b-7d4e-9f3a-2b6c8d0e1f42";
const OTHER = "0193a5e2-7c1b-7d4e-9f3a-2b6c8d0e1f43";

describe("the notification taxonomy", () => {
  it("is exactly this: each type, its category, the record it is about, and the permission its recipient needs", () => {
    expect(notificationDefinitions).toEqual({
      PROJECT_MEMBER_ADDED: { category: "WORK", entityType: "project" },
      PROJECT_STATUS_CHANGED: { category: "WORK", entityType: "project" },
      TASK_ASSIGNED: { category: "WORK", entityType: "task" },
      TASK_STATUS_CHANGED: { category: "WORK", entityType: "task" },
      EXPENSE_SUBMITTED: { category: "EXPENSES", entityType: "expense", requiredPermission: "expenses:review" },
      EXPENSE_APPROVED: { category: "EXPENSES", entityType: "expense" },
      EXPENSE_REJECTED: { category: "EXPENSES", entityType: "expense" },
      EXPENSE_PAID: { category: "EXPENSES", entityType: "expense" },
      PAYMENT_RECORDED: { category: "FINANCE", entityType: "invoice", requiredPermission: "finance:view" },
      PAYMENT_REVERSED: { category: "FINANCE", entityType: "invoice", requiredPermission: "finance:view" },
      INVITATION_ACCEPTED: { category: "ACCOUNT", entityType: "invitation", requiredPermission: "invitations:manage" },
      ROLE_CHANGED: { category: "ACCOUNT", entityType: "member" },
    });
    expect(Object.keys(notificationDefinitions).sort()).toEqual([...NOTIFICATION_TYPES].sort());
  });

  it("which roles can receive each restricted type", () => {
    const receivers = (type: (typeof NOTIFICATION_TYPES)[number]) => {
      const permission = notificationDefinitions[type].requiredPermission;
      return ROLES.filter((role) => permission === undefined || can(role, permission));
    };
    // No financial notice can reach an employee; nor a request to review an expense, nor news of an invitation.
    expect(receivers("PAYMENT_RECORDED")).toEqual(["OWNER", "ADMIN", "MANAGER"]);
    expect(receivers("PAYMENT_REVERSED")).toEqual(["OWNER", "ADMIN", "MANAGER"]);
    expect(receivers("EXPENSE_SUBMITTED")).toEqual(["OWNER", "ADMIN", "MANAGER"]);
    expect(receivers("INVITATION_ACCEPTED")).toEqual(["OWNER", "ADMIN"]);
    expect(receivers("TASK_ASSIGNED")).toEqual([...ROLES]);
    expect(receivers("EXPENSE_APPROVED")).toEqual([...ROLES]);
  });

  it("the account category is the only one that cannot be switched off", () => {
    expect([...OPTIONAL_CATEGORIES]).toEqual(["WORK", "EXPENSES", "FINANCE"]);
    expect(NOTIFICATION_CATEGORIES.filter((category) => !isOptionalCategory(category))).toEqual(["ACCOUNT"]);
    expect(categoryOf("ROLE_CHANGED")).toBe("ACCOUNT");
    expect(categoryOf("TASK_ASSIGNED")).toBe("WORK");
  });

  it("metadata is a closed shape per type: ids for a link, and nothing else", () => {
    expect(parseNotificationMetadata("TASK_ASSIGNED", { projectId: ID })).toEqual({ projectId: ID });
    expect(parseNotificationMetadata("EXPENSE_APPROVED", undefined)).toEqual({});
    expect(() => parseNotificationMetadata("TASK_ASSIGNED", {})).toThrow();
    expect(() => parseNotificationMetadata("TASK_ASSIGNED", { projectId: "not-an-id" })).toThrow();
    for (const extra of [{ token: "x" }, { email: "a@b.test" }, { amount: "5" }, { href: "https://evil.test" }, { html: "<script>" }]) {
      expect(() => parseNotificationMetadata("TASK_ASSIGNED", { projectId: ID, ...extra })).toThrow();
      expect(() => parseNotificationMetadata("PAYMENT_RECORDED", extra)).toThrow();
    }
    // Reading back something unexpected yields nothing, rather than trusting it.
    expect(readNotificationMetadata("TASK_ASSIGNED", { projectId: ID, href: "https://evil.test" })).toEqual({});
    expect(readNotificationMetadata("TASK_ASSIGNED", "nonsense")).toEqual({});
    expect(readNotificationMetadata("TASK_ASSIGNED", { projectId: ID })).toEqual({ projectId: ID });
  });

  it("text is bounded and cleaned rather than rejected", () => {
    expect(clip("  A   title\nwith\tbreaks  ", 50)).toBe("A title with breaks");
    expect(clip("x".repeat(300), TITLE_MAX)).toHaveLength(TITLE_MAX);
    expect(clip("x".repeat(300), TITLE_MAX).endsWith("…")).toBe(true);
    expect(clip("x".repeat(BODY_MAX), BODY_MAX)).toBe("x".repeat(BODY_MAX));
    expect(clip("a\u0000b\u0007c", 10)).toBe("a b c");
    expect(quoted("Alpha")).toBe("“Alpha”");
    expect(quoted("y".repeat(500)).length).toBeLessThanOrEqual(122);
  });

  it("has neutral wording for every kind of record that can become unavailable", () => {
    for (const type of NOTIFICATION_TYPES) {
      const text = unavailableText[notificationDefinitions[type].entityType];
      expect(text.length).toBeGreaterThan(10);
      expect(text).not.toMatch(/“/); // never a name
    }
  });
});

describe("describing activity", () => {
  const who = (id: unknown) => (id === ID ? "Nicole" : id === OTHER ? "Jordan" : id === null ? "nobody" : "a former member");

  it("has a description for every action the application records, and for no others", () => {
    expect(Object.keys(activityDefinitions).sort()).toEqual([...activityActions].sort());
    for (const action of activityActions) {
      expect(ACTIVITY_CATEGORIES).toContain(activityDefinitions[action].category);
      expect(activityDefinitions[action].label.length).toBeGreaterThan(3);
      // Even with no metadata at all, a sentence comes out and nothing throws.
      for (const metadata of [{}, null, "junk", [], { fields: "not-a-list" }]) {
        const sentence = describeActivity(action, metadata, who);
        expect(sentence.endsWith(".")).toBe(true);
        expect(sentence).not.toMatch(/undefined|null|\[object/);
      }
    }
  });

  it("every category has actions, and together they cover everything once", () => {
    const all = ACTIVITY_CATEGORIES.flatMap((category) => actionsInCategory(category));
    expect(all.sort()).toEqual([...activityActions].sort());
    for (const category of ACTIVITY_CATEGORIES) expect(actionsInCategory(category).length).toBeGreaterThan(0);
  });

  it("builds sentences from the recorded metadata", () => {
    expect(describeActivity("task.status_changed", { from: "TODO", to: "DONE" }, who)).toBe("Moved a task from to do to done.");
    expect(describeActivity("task.assigned", { assigneeMemberId: OTHER }, who)).toBe("Assigned a task to Jordan.");
    expect(describeActivity("task.assigned", { assigneeMemberId: null }, who)).toBe("Left a task unassigned.");
    expect(describeActivity("task.created", { projectId: ID, priority: "HIGH", assigneeMemberId: null }, who)).toBe("Created a task (high priority).");
    expect(describeActivity("project.created", { status: "PLANNED", leadMemberId: ID }, who)).toBe("Created a project (planned), led by Nicole.");
    expect(describeActivity("project.updated", { fields: ["name", "status", "dueDate"] }, who)).toBe("Changed a project’s name, status and due date.");
    expect(describeActivity("project.member_removed", { memberId: OTHER, tasksUnassigned: 2 }, who)).toBe(
      "Removed Jordan from a project; 2 of their tasks were left unassigned.",
    );
    expect(describeActivity("member.role_changed", { from: "EMPLOYEE", to: "MANAGER" }, who)).toBe("Changed a member’s role from Employee to Manager.");
    expect(describeActivity("department.created", { name: "Engineering" }, who)).toBe("Created the department “Engineering”.");
    expect(describeActivity("department.manager_changed", { fromMemberId: null, toMemberId: ID, reason: "assigned" }, who)).toBe("Made Nicole the department’s manager.");
    expect(describeActivity("department.manager_changed", { fromMemberId: ID, toMemberId: null, reason: "member_suspended" }, who)).toBe(
      "The department was left without a manager (was Nicole) because the manager was suspended.",
    );
    expect(describeActivity("invitation.accepted", { role: "EMPLOYEE", outcome: "reactivated" }, who)).toBe("Accepted an invitation and rejoined as Employee.");
    expect(describeActivity("expense.approved", { submittedByMemberId: OTHER, currency: "USD", amount: "45.50" }, who)).toBe("Approved an expense of USD 45.50 filed by Jordan.");
  });

  it("writes amounts exactly as recorded, with their currency, and never adds anything up", () => {
    expect(describeActivity("invoice.issued", { number: "INV-2026-000007", currency: "USD", total: "1234.50" }, who)).toBe("Issued invoice INV-2026-000007 for USD 1,234.50.");
    expect(describeActivity("payment.recorded", { invoiceId: ID, currency: "RWF", amount: "5000", method: "MOBILE_MONEY" }, who)).toBe("Recorded a payment of RWF 5,000 (mobile money).");
    expect(describeActivity("payment.reversed", { invoiceId: ID, currency: "USD", amount: "100.00" }, who)).toBe("Reversed a payment of USD 100.00.");
    // A currency this version does not know is shown as recorded, not reinterpreted.
    expect(describeActivity("expense.paid", { currency: "XYZ", amount: "10.00" }, who)).toBe("Marked an expense of XYZ 10.00 as paid.");
  });

  it("says only what was recorded: a sentence never contains a name the entry does not hold", () => {
    // The trail holds no project names, task titles, client names or expense titles, so none can appear.
    const sentences = activityActions.map((action) => describeActivity(action, { name: "RecordedName", number: "INV-1", currency: "USD", amount: "1.00", total: "1.00" }, () => "Someone"));
    for (const sentence of sentences) expect(sentence).not.toMatch(/Alpha|Fix login|Northwind/);
    // Names that ARE recorded (a department's, a category's, an organization's) are used, in quotes.
    expect(describeActivity("department.deleted", { name: "Old Team" }, who)).toBe("Deleted the department “Old Team”.");
    expect(describeActivity("expense_category.updated", { name: "Travel" }, who)).toBe("Renamed an expense category to “Travel”.");
  });

  it("people the viewer may not see are not named", () => {
    const hidden = () => "a former member";
    expect(describeActivity("project.member_added", { memberId: ID }, hidden)).toBe("Added a former member to a project.");
    expect(describeActivity("project.lead_changed", { fromMemberId: ID, toMemberId: OTHER }, hidden)).toBe("Changed a project’s lead from a former member to a former member.");
  });

  it("an action from another version is named plainly, not guessed at", () => {
    expect(describeActivity("warp.engaged", { speed: 9 }, who)).toBe("Recorded an event this version of NEXUS does not describe.");
  });

  it("finds the kinds of event a search names, and the people an entry refers to", () => {
    expect(actionsMatching("approved")).toEqual(["expense.approved"]);
    expect(actionsMatching("  INVOICE ").sort()).toEqual(["invoice.created", "invoice.deleted", "invoice.issued", "invoice.updated", "invoice.voided"].sort());
    expect(actionsMatching("")).toEqual([]);
    expect(actionsMatching("zzz")).toEqual([]);
    expect(referencedMemberIds({ fromMemberId: ID, toMemberId: OTHER, reason: "assigned" })).toEqual([ID, OTHER]);
    expect(referencedMemberIds({ assigneeMemberId: null })).toEqual([]);
    expect(referencedMemberIds(null)).toEqual([]);
  });
});
