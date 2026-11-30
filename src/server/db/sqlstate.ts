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
} as const;

export type NexusSqlStateCode =
  (typeof NexusSqlState)[keyof typeof NexusSqlState];
