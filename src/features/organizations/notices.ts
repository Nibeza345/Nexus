/**
 * Confirmations shown after a redirect (`?notice=<key>`). As with account
 * notices, the key is looked up in this closed list; text from the URL is
 * never rendered.
 */
export const organizationNotices = {
  verified: "Your email is confirmed and you are signed in.",
  created: "Your organization is ready.",
  "settings-saved": "Settings saved.",
  "role-changed": "Role updated.",
  "member-suspended": "Member suspended. They can no longer access this organization.",
  "member-reactivated": "Member reactivated.",
  "member-removed": "Member removed from the organization.",
  "ownership-transferred": "Ownership transferred. You are now an admin.",
  "organization-deleted": "The organization has been deleted.",
  left: "You have left the organization.",
  "invitation-sent": "Invitation sent.",
  "invitation-resent": "Invitation sent again. The earlier link no longer works.",
  "invitation-revoked": "Invitation revoked. Its link no longer works.",
  "invitation-undelivered":
    "The invitation was saved, but the email could not be sent. Use Resend to try again in a minute.",
  "project-created": "Project created.",
  "project-saved": "Project saved.",
  "project-archived": "Project archived. It is now read-only.",
  "project-restored": "Project restored.",
  "project-member-added": "Added to the project.",
  "project-member-removed": "Removed from the project. Their tasks in it are now unassigned.",
  "task-created": "Task created.",
  "task-saved": "Task saved.",
  "task-status-changed": "Task status updated.",
  "department-created": "Department created.",
  "department-saved": "Department saved.",
  "department-archived": "Department archived.",
  "department-restored": "Department restored.",
  "department-deleted": "Department deleted.",
  "employee-saved": "Work profile saved.",
  "client-created": "Client created.",
  "client-saved": "Client saved.",
  "client-archived": "Client archived.",
  "client-restored": "Client restored.",
  "invoice-created": "Draft invoice created.",
  "invoice-saved": "Draft invoice saved.",
  "invoice-deleted": "Draft invoice deleted.",
  "invoice-issued": "Invoice issued. It can no longer be edited.",
  "invoice-voided": "Invoice voided. Its number is kept and will not be reused.",
  "payment-recorded": "Payment recorded.",
  "payment-reversed": "Payment reversed. The invoice balance has been restored.",
  "expense-created": "Expense saved as a draft.",
  "expense-saved": "Expense saved.",
  "expense-deleted": "Draft expense deleted.",
  "expense-submitted": "Expense submitted for approval.",
  "expense-reopened": "Expense reopened as a draft. Correct it and submit it again.",
  "expense-approved": "Expense approved.",
  "expense-rejected": "Expense rejected.",
  "expense-paid": "Expense marked as paid.",
  "category-created": "Category created.",
  "category-saved": "Category saved.",
  "category-archived": "Category archived.",
  "category-restored": "Category restored.",
  "notification-read": "Marked as read.",
  "notifications-read": "All notifications marked as read.",
  "notification-unavailable": "That notification is about something you can no longer open. It has been marked as read.",
  "preferences-saved": "Notification preferences saved.",
  joined: "You have joined the organization.",
  "already-member": "You were already a member of this organization. Your role has not changed.",
} as const;

export type OrganizationNotice = keyof typeof organizationNotices;

export function organizationNoticeFor(value: unknown): string | undefined {
  return typeof value === "string" && Object.hasOwn(organizationNotices, value)
    ? organizationNotices[value as OrganizationNotice]
    : undefined;
}

/** Notices that report a problem rather than a success. */
export const isWarningNotice = (value: unknown): boolean => value === "invitation-undelivered";

export const withNotice = (path: string, notice: OrganizationNotice): string =>
  `${path}?notice=${notice}`;
