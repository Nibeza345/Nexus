/**
 * Errors the business layer raises on purpose.
 *
 * A `DomainError` carries a `kind` (what sort of failure) and a `reason`
 * from a closed list. The UI layer maps the reason to user-facing copy; the
 * error's own message is for logs and tests only and is never shown. Anything
 * that is not a DomainError is a bug or an infrastructure failure, and
 * callers must replace it with a generic message.
 */
export const domainErrorReasons = [
  // not_found
  "organization_not_found",
  "member_not_found",
  "invitation_not_found",
  // A project or task that does not exist, belongs to another organization,
  // or that the caller may not see: one answer for all three.
  "project_not_found",
  "task_not_found",
  "department_not_found",
  "client_not_found",
  "invoice_not_found",
  "payment_not_found",
  "expense_not_found",
  "expense_category_not_found",
  "notification_not_found",
  // The single answer an invitee gets for an unknown, expired, revoked,
  // declined or already-used invitation.
  "invitation_invalid",
  // forbidden
  "insufficient_role",
  "self_action",
  "reauthentication_required",
  // Nobody approves or rejects their own expense.
  "self_review",
  "invitation_email_mismatch",
  "email_not_verified",
  // conflict
  "last_owner",
  "slug_taken",
  "member_not_active",
  "member_not_suspended",
  "member_already_removed",
  "no_change",
  "confirmation_mismatch",
  "already_member",
  "invitation_exists",
  "invitation_not_pending",
  "invitation_resend_too_soon",
  "invitation_send_limit",
  "project_archived",
  "lead_not_eligible",
  "already_project_member",
  "project_lead_required",
  "assignee_not_on_project",
  // The member leads one or more projects and cannot stop being active
  // until someone else leads them.
  "leads_projects",
  "department_name_taken",
  "department_archived",
  "department_not_empty",
  "client_archived",
  "invoice_not_draft",
  "invoice_not_payable",
  "invoice_has_payments",
  "invoice_not_issuable",
  "invoice_not_voidable",
  "payment_exceeds_balance",
  "payment_already_reversed",
  "expense_wrong_status",
  "expense_category_archived",
  "expense_category_name_taken",
  // rate_limited
  "rate_limited",
  // invalid
  "invalid_input",
  "slug_invalid",
  "slug_reserved",
] as const;

export type DomainErrorReason = (typeof domainErrorReasons)[number];
export type DomainErrorKind = "not_found" | "forbidden" | "conflict" | "invalid" | "rate_limited";

export class DomainError extends Error {
  constructor(
    readonly kind: DomainErrorKind,
    readonly reason: DomainErrorReason,
  ) {
    super(`${kind}: ${reason}`);
    this.name = "DomainError";
  }
}

export const notFound = (
  reason:
    | "organization_not_found"
    | "member_not_found"
    | "invitation_not_found"
    | "invitation_invalid"
    | "project_not_found"
    | "task_not_found"
    | "department_not_found"
    | "client_not_found"
    | "invoice_not_found"
    | "payment_not_found"
    | "expense_not_found"
    | "expense_category_not_found"
    | "notification_not_found",
) => new DomainError("not_found", reason);
export const forbidden = (
  reason:
    | "insufficient_role"
    | "self_action"
    | "reauthentication_required"
    | "self_review"
    | "invitation_email_mismatch"
    | "email_not_verified",
) => new DomainError("forbidden", reason);
export const conflict = (
  reason:
    | "last_owner"
    | "slug_taken"
    | "member_not_active"
    | "member_not_suspended"
    | "member_already_removed"
    | "no_change"
    | "confirmation_mismatch"
    | "already_member"
    | "invitation_exists"
    | "invitation_not_pending"
    | "invitation_resend_too_soon"
    | "invitation_send_limit"
    | "project_archived"
    | "lead_not_eligible"
    | "already_project_member"
    | "project_lead_required"
    | "assignee_not_on_project"
    | "leads_projects"
    | "department_name_taken"
    | "department_archived"
    | "department_not_empty"
    | "client_archived"
    | "invoice_not_draft"
    | "invoice_not_payable"
    | "invoice_has_payments"
    | "invoice_not_issuable"
    | "invoice_not_voidable"
    | "payment_exceeds_balance"
    | "payment_already_reversed"
    | "expense_wrong_status"
    | "expense_category_archived"
    | "expense_category_name_taken",
) => new DomainError("conflict", reason);
export const invalid = (reason: "invalid_input" | "slug_invalid" | "slug_reserved") =>
  new DomainError("invalid", reason);
/** Too many requests. Carries no detail about which limit or how far over. */
export const rateLimited = () => new DomainError("rate_limited", "rate_limited");
