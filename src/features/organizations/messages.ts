import type { FormState } from "@/lib/form-state";
import { DomainError, type DomainErrorReason } from "@/server/errors";
import { logServerError } from "@/lib/error-report";

/**
 * User-facing copy for every reason the business layer can refuse a request.
 * This is the only text an organization action ever returns for a failure.
 */
export const reasonMessages: Record<DomainErrorReason, string> = {
  organization_not_found: "This organization is no longer available to you.",
  member_not_found: "That member could not be found. They may have been removed.",
  invitation_not_found: "That invitation could not be found.",
  invitation_invalid: "This invitation is no longer valid. Ask for a new one.",
  invitation_email_mismatch:
    "This invitation was sent to a different email address. Sign in with that address to accept it.",
  email_not_verified: "Confirm your email address before accepting an invitation.",
  already_member: "That person is already a member of this organization.",
  invitation_exists:
    "That address already has a pending invitation with a different role. Revoke it first, or resend it.",
  invitation_not_pending: "That invitation is no longer pending. Send a new one.",
  invitation_resend_too_soon: "That invitation was sent a moment ago. Wait a minute before sending it again.",
  invitation_send_limit:
    "That invitation has been sent the maximum number of times. Revoke it and send a new one.",
  project_not_found: "That project could not be found.",
  task_not_found: "That task could not be found.",
  project_archived: "This project is archived. Restore it to make changes.",
  lead_not_eligible: "A project lead must be a manager, an admin or an owner.",
  already_project_member: "That person is already on this project.",
  project_lead_required: "The project lead cannot be removed. Choose another lead first.",
  assignee_not_on_project: "Tasks can only be assigned to people on the project.",
  department_not_found: "That department could not be found.",
  department_name_taken: "This organization already has a department with that name.",
  department_archived: "This department is archived. Restore it to make changes or assign people to it.",
  department_not_empty: "People are still assigned to this department. Move them to another department first.",
  client_not_found: "That client could not be found.",
  invoice_not_found: "That invoice could not be found.",
  payment_not_found: "That payment could not be found.",
  expense_not_found: "That expense could not be found.",
  notification_not_found: "That notification could not be found.",
  expense_category_not_found: "That category could not be found.",
  self_review: "You cannot approve or reject your own expense. Someone else has to review it.",
  client_archived: "This client is archived. Restore them before invoicing them.",
  invoice_not_draft: "This invoice has been issued and can no longer be edited. Void it and issue a corrected one.",
  invoice_not_payable: "Payments can only be recorded against an issued invoice that still has a balance.",
  invoice_has_payments: "This invoice has payments recorded against it. Reverse them before voiding it.",
  invoice_not_issuable: "An invoice needs at least one line, a total above zero, and an issue and due date before it can be issued.",
  invoice_not_voidable: "Only an issued invoice with nothing paid against it can be voided.",
  payment_exceeds_balance: "That is more than the outstanding balance of this invoice.",
  payment_already_reversed: "That payment has already been reversed.",
  expense_wrong_status: "This expense is no longer in a state that allows that.",
  expense_category_archived: "That category is archived. Choose another.",
  expense_category_name_taken: "This organization already has a category with that name.",
  leads_projects:
    "This person leads one or more projects. An owner or admin must choose another lead for them first.",
  insufficient_role: "Your role does not allow this.",
  self_action: "You cannot do this to your own membership.",
  reauthentication_required: "For your security, sign out and sign in again before doing this.",
  last_owner:
    "An organization needs at least one active owner. Transfer ownership to someone else first.",
  slug_taken: "That address is already in use. Choose another.",
  member_not_active: "That member is not active.",
  member_not_suspended: "That member is not suspended.",
  member_already_removed: "That member has already been removed.",
  no_change: "That is already their role.",
  confirmation_mismatch: "The text you typed does not match the organization's address.",
  rate_limited: "You are doing that too often. Wait a while and try again.",
  invalid_input: "Check the details you entered and try again.",
  slug_invalid: "That address is not valid.",
  slug_reserved: "That address is reserved. Choose another.",
};

export const GENERIC_FAILURE = "Something went wrong. Try again.";

/**
 * Turns anything thrown by a service into a form state.
 *
 * A DomainError becomes its message. Everything else (a database error, a
 * bug) is logged on the server (its class, code and origin, never its
 * message: see src/lib/error-report.ts) and replaced with a generic message,
 * so no SQL, constraint name, row content or stack trace can reach a response.
 */
export function failureState(error: unknown, operation: string): FormState {
  if (error instanceof DomainError) {
    return { status: "error", code: error.reason, message: reasonMessages[error.reason] };
  }
  logServerError("action", { operation }, error);
  return { status: "error", code: "unknown", message: GENERIC_FAILURE };
}
