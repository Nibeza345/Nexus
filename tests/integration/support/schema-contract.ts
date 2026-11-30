/**
 * The schema contract: everything the database must contain that
 * schema.prisma cannot express, plus the classification of every table.
 *
 * Prisma is blind to CHECK constraints, partial indexes and triggers. It will
 * not complain if one disappears, so this file is the source of truth and
 * schema-contract.test.ts compares it with the live catalog in both
 * directions: nothing missing, nothing unlisted.
 *
 * When a migration adds a table or a hand-written object, add it here.
 */

/** Tables with no organization_id. Their rows are not owned by a tenant. */
export const globalTables = [
  "users",
  "sessions",
  "accounts",
  "verifications",
  "rate_limits",
  "organizations",
] as const;

/**
 * Tenant-owned tables. Each must have organization_id NOT NULL referencing
 * organizations with ON DELETE RESTRICT, UNIQUE (organization_id, id), and
 * an organization_id immutability trigger. The tests enforce all three.
 */
export const tenantTables = [
  "organization_members",
  "departments",
  "invitations",
  "activity_logs",
  "projects",
  "project_members",
  "tasks",
] as const;

export const enums: Record<string, readonly string[]> = {
  org_role: ["OWNER", "ADMIN", "MANAGER", "EMPLOYEE"],
  member_status: ["ACTIVE", "SUSPENDED", "REMOVED"],
  invitation_status: ["PENDING", "ACCEPTED", "DECLINED", "REVOKED", "EXPIRED"],
  project_status: ["PLANNED", "ACTIVE", "ON_HOLD", "COMPLETED"],
  task_status: ["TODO", "IN_PROGRESS", "IN_REVIEW", "DONE", "CANCELLED"],
  task_priority: ["LOW", "MEDIUM", "HIGH", "URGENT"],
};

/**
 * `definition` fragments are matched against pg_get_constraintdef(), which
 * prints PostgreSQL's normalised form of the expression.
 */
export const checkConstraints: Record<
  string,
  { table: string; definition: readonly string[] }
> = {
  organizations_slug_format_check: {
    table: "organizations",
    definition: ["slug ~ '^[a-z0-9][a-z0-9-]{1,46}[a-z0-9]$'"],
  },
  organizations_brand_color_format_check: {
    table: "organizations",
    definition: ["brand_color IS NULL", "brand_color ~ '^#[0-9a-fA-F]{6}$'"],
  },
  organizations_currency_format_check: {
    table: "organizations",
    definition: ["currency ~ '^[A-Z]{3}$'"],
  },
  organizations_next_invoice_number_check: {
    table: "organizations",
    definition: ["next_invoice_number >= 1"],
  },
  invitations_role_not_owner_check: {
    table: "invitations",
    definition: ["role <> 'OWNER'::org_role"],
  },
  invitations_email_lowercase_check: {
    table: "invitations",
    definition: ["email = lower(email)"],
  },
  invitations_send_count_check: {
    table: "invitations",
    definition: ["send_count >= 1"],
  },
  departments_name_check: {
    table: "departments",
    definition: ["btrim(name) <> ''::text", "char_length(name) <= 80"],
  },
  departments_description_check: {
    table: "departments",
    definition: ["description IS NULL", "char_length(description) <= 2000"],
  },
  departments_archived_without_manager_check: {
    table: "departments",
    definition: ["archived_at IS NULL", "manager_member_id IS NULL"],
  },
  organization_members_job_title_check: {
    table: "organization_members",
    definition: ["job_title IS NULL", "btrim(job_title) <> ''::text", "char_length(job_title) <= 120"],
  },
  projects_name_check: {
    table: "projects",
    definition: ["btrim(name) <> ''::text", "char_length(name) <= 120"],
  },
  projects_dates_check: {
    table: "projects",
    definition: ["due_date IS NULL", "due_date >= start_date"],
  },
  tasks_title_check: {
    table: "tasks",
    definition: ["btrim(title) <> ''::text", "char_length(title) <= 200"],
  },
  tasks_completed_at_check: {
    table: "tasks",
    definition: ["status = 'DONE'::task_status", "completed_at IS NOT NULL"],
  },
};

export const partialIndexes: Record<
  string,
  { table: string; unique: boolean; columns: readonly string[]; predicate: string }
> = {
  invitations_one_pending_per_email_key: {
    table: "invitations",
    unique: true,
    columns: ["organization_id", "email"],
    predicate: "(status = 'PENDING'::invitation_status)",
  },
};

export const triggerFunctions = [
  "nexus_forbid_mutation",
  "nexus_forbid_organization_id_change",
  "nexus_assert_organization_has_owner",
  "nexus_serialize_owner_change",
  "nexus_assert_project_lead_active",
  "nexus_assert_department_invariants",
] as const;

export type TriggerEvent = "INSERT" | "UPDATE" | "DELETE" | "TRUNCATE";

export interface TriggerContract {
  table: string;
  function: (typeof triggerFunctions)[number];
  timing: "BEFORE" | "AFTER";
  level: "ROW" | "STATEMENT";
  events: readonly TriggerEvent[];
  /** True when the trigger has a WHEN (...) condition. */
  conditional: boolean;
  /**
   * True for a constraint trigger declared DEFERRABLE INITIALLY DEFERRED:
   * it runs at COMMIT rather than after its statement. Defaults to false.
   */
  deferred?: boolean;
}

const organizationIdImmutable = (table: string): TriggerContract => ({
  table,
  function: "nexus_forbid_organization_id_change",
  timing: "BEFORE",
  level: "ROW",
  events: ["UPDATE"],
  conditional: true,
});

export const immutabilityTriggerName = (table: string): string =>
  `${table}_organization_id_immutable`;

export const triggers: Record<string, TriggerContract> = {
  activity_logs_append_only: {
    table: "activity_logs",
    function: "nexus_forbid_mutation",
    timing: "BEFORE",
    level: "ROW",
    events: ["UPDATE", "DELETE"],
    conditional: false,
  },
  activity_logs_no_truncate: {
    table: "activity_logs",
    function: "nexus_forbid_mutation",
    timing: "BEFORE",
    level: "STATEMENT",
    events: ["TRUNCATE"],
    conditional: false,
  },
  ...Object.fromEntries(
    tenantTables.map((table) => [
      immutabilityTriggerName(table),
      organizationIdImmutable(table),
    ]),
  ),

  // Ownership invariant: every live organization has an active owner at
  // commit. Two deferred checks, and two immediate triggers that serialize
  // the transactions able to break it (migration 2: organization_owner_invariant).
  organizations_require_active_owner: {
    table: "organizations",
    function: "nexus_assert_organization_has_owner",
    timing: "AFTER",
    level: "ROW",
    events: ["INSERT", "UPDATE"],
    conditional: false,
    deferred: true,
  },
  organization_members_require_active_owner: {
    table: "organization_members",
    function: "nexus_assert_organization_has_owner",
    timing: "AFTER",
    level: "ROW",
    events: ["INSERT", "UPDATE", "DELETE"],
    conditional: false,
    deferred: true,
  },
  organization_members_serialize_owner_update: {
    table: "organization_members",
    function: "nexus_serialize_owner_change",
    timing: "BEFORE",
    level: "ROW",
    events: ["UPDATE"],
    conditional: true,
  },
  // Project lead invariant: a project's lead is an ACTIVE member at commit
  // (migration 4: project_lead_invariant). That the lead is on the project
  // is a deferred foreign key, which Prisma models; see project-constraints.
  projects_require_active_lead: {
    table: "projects",
    function: "nexus_assert_project_lead_active",
    timing: "AFTER",
    level: "ROW",
    events: ["INSERT", "UPDATE"],
    conditional: false,
    deferred: true,
  },
  organization_members_lead_stays_active: {
    table: "organization_members",
    function: "nexus_assert_project_lead_active",
    timing: "AFTER",
    level: "ROW",
    events: ["UPDATE"],
    conditional: false,
    deferred: true,
  },
  // Department invariants at commit (migration 5: departments_and_work_profiles):
  // a manager is an ACTIVE member (NX005); nobody is assigned to an archived
  // department (NX006).
  departments_consistent: {
    table: "departments",
    function: "nexus_assert_department_invariants",
    timing: "AFTER",
    level: "ROW",
    events: ["INSERT", "UPDATE"],
    conditional: false,
    deferred: true,
  },
  organization_members_department_consistent: {
    table: "organization_members",
    function: "nexus_assert_department_invariants",
    timing: "AFTER",
    level: "ROW",
    events: ["INSERT", "UPDATE"],
    conditional: false,
    deferred: true,
  },
  organization_members_serialize_owner_delete: {
    table: "organization_members",
    function: "nexus_serialize_owner_change",
    timing: "BEFORE",
    level: "ROW",
    events: ["DELETE"],
    conditional: true,
  },
};

/**
 * The only foreign keys allowed to cascade deletes. Everything with history
 * uses RESTRICT; SET NULL is never used (it would null organization_id on a
 * composite key).
 */
export const cascadingForeignKeys = [
  "sessions_user_id_fkey",
  "accounts_user_id_fkey",
] as const;

/**
 * The only foreign keys that are DEFERRABLE INITIALLY DEFERRED. PostgreSQL
 * cannot defer ON DELETE RESTRICT, so these are NO ACTION: the delete is
 * still refused, at COMMIT instead of at the statement. That is what lets
 * two rows that depend on each other be written in one transaction.
 * Everything else must be RESTRICT (or an allow-listed CASCADE) and not
 * deferrable.
 */
export const deferredForeignKeys = [
  // A project's lead is one of the project's own members.
  "projects_organization_id_id_lead_member_id_fkey",
] as const;
