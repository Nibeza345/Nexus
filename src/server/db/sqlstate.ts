/**
 * Application-defined SQLSTATE codes raised by NEXUS database triggers.
 *
 * They live in a private class ("NX") so they can never be confused with a
 * standard PostgreSQL error. The trigger functions that raise them are in the
 * migration that introduces each table; the integration tests assert that the
 * database really raises these exact codes.
 */
export const NexusSqlState = {
  /** UPDATE, DELETE or TRUNCATE on an append-only table (activity_logs). */
  appendOnlyViolation: "NX001",
  /** An attempt to change organization_id on a tenant-owned row. */
  organizationIdImmutable: "NX002",
  /**
   * A commit that would leave a live organization without an active owner.
   * Raised by a deferred constraint trigger, so it surfaces at COMMIT.
   */
  organizationWithoutOwner: "NX003",
  /**
   * A commit that would leave a project led by a member who is not ACTIVE.
   * Raised by a deferred constraint trigger, so it surfaces at COMMIT.
   */
  projectLeadNotActive: "NX004",
  /** A commit that would leave a department managed by a member who is not ACTIVE. */
  departmentManagerNotActive: "NX005",
  /** A commit that would leave a member assigned to an archived department. */
  archivedDepartmentInUse: "NX006",
  /** A change to an invoice, or its lines, after it has been issued. */
  issuedInvoiceImmutable: "NX007",
  /** An edit or delete of a recorded payment (only a single reversal is allowed). */
  paymentImmutable: "NX008",
  /** A commit that would leave an invoice disagreeing with its lines or its payments. */
  invoiceInconsistent: "NX009",
  /** A change to the contents of an expense after it was submitted, any change to a paid one, or a delete of either. */
  expenseImmutable: "NX010",
  /** A change to who a notification is for or what it is about, or any change to one that has been read. */
  notificationImmutable: "NX011",
} as const;

export type NexusSqlStateCode =
  (typeof NexusSqlState)[keyof typeof NexusSqlState];
