import type { ActivityAction } from "@/server/audit/activity";
import { displayStored, isSupportedCurrency } from "@/server/finance/money";
import { paymentMethodLabels, type PaymentMethod } from "@/server/rbac/finance";
import { projectStatusLabels, taskPriorityLabels, taskStatusLabels, type ProjectStatus, type TaskPriority, type TaskStatus } from "@/server/rbac/projects";
import { roleLabels, type Role } from "@/server/rbac/roles";

/**
 * Turning an audit entry into a sentence. Pure: no database.
 *
 * Historical accuracy is the rule this file is built around. A sentence is
 * made ONLY from what the entry itself recorded when the event happened: the
 * action, and its metadata (statuses, roles, amounts, invoice numbers, the
 * names of changed fields, and the few names the trail records on purpose,
 * such as a department's). It never looks up what a project or a task is
 * called today and writes that into the past.
 *
 * The audit trail deliberately does not record project names, task titles,
 * client names or expense titles. So a sentence says "Created a task", not
 * "Created 'Fix login'". The page may show, separately and labelled as
 * current, what the record is called now, for a viewer who may open it.
 *
 * People are referred to by id in the metadata. `who` turns an id into a
 * name the viewer is allowed to see, or a neutral phrase.
 */

export const ACTIVITY_CATEGORIES = ["organization", "departments", "projects", "tasks", "finance", "expenses"] as const;
export type ActivityCategory = (typeof ACTIVITY_CATEGORIES)[number];

export const activityCategoryLabels: Record<ActivityCategory, string> = {
  organization: "Organization and members",
  departments: "Departments",
  projects: "Projects",
  tasks: "Tasks",
  finance: "Clients, invoices and payments",
  expenses: "Expenses",
};

export const ACTIVITY_ENTITY_TYPES = [
  "organization",
  "member",
  "invitation",
  "department",
  "project",
  "task",
  "client",
  "invoice",
  "payment",
  "expense",
  "expense_category",
] as const;
export type ActivityEntityType = (typeof ACTIVITY_ENTITY_TYPES)[number];

export const activityEntityLabels: Record<ActivityEntityType, string> = {
  organization: "Organization",
  member: "Member",
  invitation: "Invitation",
  department: "Department",
  project: "Project",
  task: "Task",
  client: "Client",
  invoice: "Invoice",
  payment: "Payment",
  expense: "Expense",
  expense_category: "Expense category",
};

type Metadata = Record<string, unknown>;
/** Resolves a member id to a name the viewer may see. */
export type Who = (memberId: unknown) => string;

interface Definition {
  category: ActivityCategory;
  /** A short name for the kind of event: shown as a tag, and what a search for words matches. */
  label: string;
  describe: (metadata: Metadata, who: Who) => string;
}

const text = (value: unknown, fallback = ""): string => (typeof value === "string" ? value : fallback);
const quoted = (value: unknown): string => `“${text(value, "unnamed")}”`;
const role = (value: unknown): string => roleLabels[value as Role] ?? "another role";
const list = (value: unknown, names: Record<string, string>): string => {
  const fields = Array.isArray(value) ? value.map((field) => names[String(field)] ?? String(field)) : [];
  if (fields.length === 0) return "details";
  return fields.length === 1 ? fields[0]! : `${fields.slice(0, -1).join(", ")} and ${fields.at(-1)}`;
};
/** An amount exactly as recorded, with its currency code. */
const amount = (metadata: Metadata): string => {
  const currency = text(metadata.currency);
  const value = text(metadata.amount ?? metadata.total);
  if (!value) return "an amount";
  try {
    return isSupportedCurrency(currency) ? displayStored(value, currency) : `${currency} ${value}`.trim();
  } catch {
    return `${currency} ${value}`.trim();
  }
};

const fieldNames: Record<string, string> = {
  name: "name",
  description: "description",
  status: "status",
  startDate: "start date",
  dueDate: "due date",
  title: "title",
  priority: "priority",
  brandColor: "brand colour",
  currency: "currency",
  timezone: "time zone",
  companyName: "company name",
  email: "email",
  phone: "phone",
  billingAddress: "billing address",
  notes: "notes",
  jobTitle: "job title",
};

const revocationReasons: Record<string, string> = {
  revoked_by_member: "",
  inviter_not_authorized: " because the person who sent it may no longer invite people",
  member_suspended: " because the person who sent it was suspended",
};
const managerReasons: Record<string, string> = {
  assigned: "",
  member_suspended: " because the manager was suspended",
  member_removed: " because the manager was removed",
  member_left: " because the manager left",
  department_archived: " because the department was archived",
};

/** One entry per action the application records. A new action cannot be added to the trail without one. */
export const activityDefinitions: Record<ActivityAction, Definition> = {
  "organization.created": { category: "organization", label: "Organization created", describe: (m) => `Created the organization ${quoted(m.name)}.` },
  "organization.updated": { category: "organization", label: "Organization settings changed", describe: (m) => `Changed the organization’s ${list(m.fields, fieldNames)}.` },
  "organization.deleted": { category: "organization", label: "Organization deleted", describe: () => "Deleted the organization." },
  "member.role_changed": {
    category: "organization",
    label: "Role changed",
    describe: (m) => `Changed a member’s role from ${role(m.from)} to ${role(m.to)}.`,
  },
  "member.suspended": { category: "organization", label: "Member suspended", describe: (m) => `Suspended a member (${role(m.role)}).` },
  "member.reactivated": { category: "organization", label: "Member reactivated", describe: (m) => `Reactivated a member (${role(m.role)}).` },
  "member.removed": { category: "organization", label: "Member removed", describe: (m) => `Removed a member (${role(m.role)}) from the organization.` },
  "member.left": { category: "organization", label: "Member left", describe: (m) => `Left the organization (was ${role(m.role)}).` },
  "ownership.transferred": {
    category: "organization",
    label: "Ownership transferred",
    describe: (m) => `Transferred ownership of the organization, and became ${role(m.previousOwnerNewRole)}. The new owner was ${role(m.newOwnerPreviousRole)} before.`,
  },
  "invitation.created": { category: "organization", label: "Invitation sent", describe: (m) => `Invited someone to join as ${role(m.role)}.` },
  "invitation.resent": { category: "organization", label: "Invitation resent", describe: (m) => `Sent an invitation again (${role(m.role)}).` },
  "invitation.revoked": {
    category: "organization",
    label: "Invitation revoked",
    describe: (m) => `An invitation was revoked${revocationReasons[text(m.reason)] ?? ""}.`,
  },
  "invitation.accepted": {
    category: "organization",
    label: "Invitation accepted",
    describe: (m) =>
      m.outcome === "already_member"
        ? "Accepted an invitation while already a member; nothing changed."
        : `Accepted an invitation and ${m.outcome === "reactivated" ? "rejoined" : "joined"} as ${role(m.role)}.`,
  },
  "invitation.declined": { category: "organization", label: "Invitation declined", describe: () => "An invitation was declined." },
  "invitation.expired": { category: "organization", label: "Invitation expired", describe: () => "An invitation expired." },
  "employee.profile_updated": { category: "organization", label: "Work profile changed", describe: (m) => `Changed a member’s ${list(m.fields, fieldNames)}.` },
  "employee.department_changed": {
    category: "organization",
    label: "Department assignment changed",
    describe: (m) =>
      m.toDepartmentId === null
        ? `Took a member out of their department${m.reason === "assigned" ? "" : " because their membership ended"}.`
        : m.fromDepartmentId === null
          ? "Assigned a member to a department."
          : "Moved a member to another department.",
  },

  "department.created": { category: "departments", label: "Department created", describe: (m) => `Created the department ${quoted(m.name)}.` },
  "department.updated": { category: "departments", label: "Department changed", describe: (m) => `Changed a department’s ${list(m.fields, fieldNames)}.` },
  "department.manager_changed": {
    category: "departments",
    label: "Department manager changed",
    describe: (m, who) =>
      m.toMemberId === null
        ? `The department was left without a manager (was ${who(m.fromMemberId)})${managerReasons[text(m.reason)] ?? ""}.`
        : m.fromMemberId === null
          ? `Made ${who(m.toMemberId)} the department’s manager.`
          : `Changed the department’s manager from ${who(m.fromMemberId)} to ${who(m.toMemberId)}.`,
  },
  "department.archived": { category: "departments", label: "Department archived", describe: () => "Archived a department." },
  "department.restored": { category: "departments", label: "Department restored", describe: () => "Restored a department." },
  "department.deleted": { category: "departments", label: "Department deleted", describe: (m) => `Deleted the department ${quoted(m.name)}.` },

  "project.created": {
    category: "projects",
    label: "Project created",
    describe: (m, who) => `Created a project (${(projectStatusLabels[m.status as ProjectStatus] ?? "status unknown").toLowerCase()}), led by ${who(m.leadMemberId)}.`,
  },
  "project.updated": { category: "projects", label: "Project changed", describe: (m) => `Changed a project’s ${list(m.fields, fieldNames)}.` },
  "project.lead_changed": {
    category: "projects",
    label: "Project lead changed",
    describe: (m, who) => `Changed a project’s lead from ${who(m.fromMemberId)} to ${who(m.toMemberId)}.`,
  },
  "project.archived": { category: "projects", label: "Project archived", describe: () => "Archived a project." },
  "project.restored": { category: "projects", label: "Project restored", describe: () => "Restored a project." },
  "project.member_added": { category: "projects", label: "Project member added", describe: (m, who) => `Added ${who(m.memberId)} to a project.` },
  "project.member_removed": {
    category: "projects",
    label: "Project member removed",
    describe: (m, who) => {
      const unassigned = typeof m.tasksUnassigned === "number" ? m.tasksUnassigned : 0;
      return `Removed ${who(m.memberId)} from a project${unassigned > 0 ? `; ${unassigned} of their ${unassigned === 1 ? "tasks was" : "tasks were"} left unassigned` : ""}.`;
    },
  },

  "task.created": {
    category: "tasks",
    label: "Task created",
    describe: (m, who) =>
      `Created a task (${(taskPriorityLabels[m.priority as TaskPriority] ?? "unknown").toLowerCase()} priority)${m.assigneeMemberId ? `, assigned to ${who(m.assigneeMemberId)}` : ""}.`,
  },
  "task.updated": { category: "tasks", label: "Task changed", describe: (m) => `Changed a task’s ${list(m.fields, fieldNames)}.` },
  "task.assigned": {
    category: "tasks",
    label: "Task assigned",
    describe: (m, who) => (m.assigneeMemberId ? `Assigned a task to ${who(m.assigneeMemberId)}.` : "Left a task unassigned."),
  },
  "task.status_changed": {
    category: "tasks",
    label: "Task status changed",
    describe: (m) => `Moved a task from ${(taskStatusLabels[m.from as TaskStatus] ?? "unknown").toLowerCase()} to ${(taskStatusLabels[m.to as TaskStatus] ?? "unknown").toLowerCase()}.`,
  },

  "client.created": { category: "finance", label: "Client added", describe: () => "Added a client." },
  "client.updated": { category: "finance", label: "Client changed", describe: (m) => `Changed a client’s ${list(m.fields, fieldNames)}.` },
  "client.archived": { category: "finance", label: "Client archived", describe: () => "Archived a client." },
  "client.restored": { category: "finance", label: "Client restored", describe: () => "Restored a client." },
  "invoice.created": { category: "finance", label: "Draft invoice created", describe: (m) => `Created a draft invoice in ${text(m.currency, "its currency")}.` },
  "invoice.updated": {
    category: "finance",
    label: "Draft invoice edited",
    describe: (m) => `Edited a draft invoice (${typeof m.lines === "number" ? `${m.lines} ${m.lines === 1 ? "line" : "lines"}` : "lines changed"}).`,
  },
  "invoice.deleted": { category: "finance", label: "Draft invoice deleted", describe: () => "Deleted a draft invoice." },
  "invoice.issued": { category: "finance", label: "Invoice issued", describe: (m) => `Issued invoice ${text(m.number, "(no number)")} for ${amount(m)}.` },
  "invoice.voided": { category: "finance", label: "Invoice voided", describe: (m) => `Voided invoice ${text(m.number, "(no number)")}.` },
  "payment.recorded": {
    category: "finance",
    label: "Payment recorded",
    describe: (m) => `Recorded a payment of ${amount(m)} (${(paymentMethodLabels[m.method as PaymentMethod] ?? "method not stated").toLowerCase()}).`,
  },
  "payment.reversed": { category: "finance", label: "Payment reversed", describe: (m) => `Reversed a payment of ${amount(m)}.` },
  "expense_category.created": { category: "expenses", label: "Expense category created", describe: (m) => `Created the expense category ${quoted(m.name)}.` },
  "expense_category.updated": { category: "expenses", label: "Expense category renamed", describe: (m) => `Renamed an expense category to ${quoted(m.name)}.` },
  "expense_category.archived": { category: "expenses", label: "Expense category archived", describe: () => "Archived an expense category." },
  "expense_category.restored": { category: "expenses", label: "Expense category restored", describe: () => "Restored an expense category." },

  "expense.created": { category: "expenses", label: "Expense drafted", describe: (m) => `Filed an expense of ${amount(m)} as a draft.` },
  "expense.updated": { category: "expenses", label: "Expense draft edited", describe: (m) => `Edited a draft expense, now ${amount(m)}.` },
  "expense.deleted": { category: "expenses", label: "Expense draft deleted", describe: () => "Deleted a draft expense." },
  "expense.submitted": { category: "expenses", label: "Expense submitted", describe: (m) => `Submitted an expense of ${amount(m)} for approval.` },
  "expense.reopened": { category: "expenses", label: "Expense reopened", describe: () => "Reopened a rejected expense as a draft." },
  "expense.approved": { category: "expenses", label: "Expense approved", describe: (m, who) => `Approved an expense of ${amount(m)} filed by ${who(m.submittedByMemberId)}.` },
  "expense.rejected": { category: "expenses", label: "Expense rejected", describe: (m, who) => `Rejected an expense filed by ${who(m.submittedByMemberId)}.` },
  "expense.paid": { category: "expenses", label: "Expense paid", describe: (m) => `Marked an expense of ${amount(m)} as paid.` },
};

export const isActivityAction = (action: string): action is ActivityAction => Object.hasOwn(activityDefinitions, action);

/** The sentence for an entry. An action this version does not know is named plainly rather than guessed at. */
export function describeActivity(action: string, metadata: unknown, who: Who): string {
  if (!isActivityAction(action)) return "Recorded an event this version of NEXUS does not describe.";
  const safe: Metadata = typeof metadata === "object" && metadata !== null && !Array.isArray(metadata) ? (metadata as Metadata) : {};
  return activityDefinitions[action].describe(safe, who);
}

export const actionsInCategory = (category: ActivityCategory): ActivityAction[] =>
  (Object.keys(activityDefinitions) as ActivityAction[]).filter((action) => activityDefinitions[action].category === category);

/** Actions whose label contains the words searched for, so "approved" finds approvals. */
export const actionsMatching = (search: string): ActivityAction[] => {
  const needle = search.trim().toLowerCase();
  if (needle === "") return [];
  return (Object.keys(activityDefinitions) as ActivityAction[]).filter((action) => activityDefinitions[action].label.toLowerCase().includes(needle));
};

/** Member ids an entry's metadata refers to, so their names can be fetched in one query for a page. */
export function referencedMemberIds(metadata: unknown): string[] {
  if (typeof metadata !== "object" || metadata === null) return [];
  const keys = ["memberId", "assigneeMemberId", "fromMemberId", "toMemberId", "leadMemberId", "previousOwnerMemberId", "submittedByMemberId"];
  return keys.map((key) => (metadata as Metadata)[key]).filter((value): value is string => typeof value === "string");
}
