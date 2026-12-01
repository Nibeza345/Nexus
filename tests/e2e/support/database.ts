import pg from "pg";

import { e2eDatabaseUrl } from "./environment.mjs";

/**
 * Direct access to the end-to-end database, for two things only:
 *  - arranging state the UI cannot create yet (adding a second member to an
 *    organization: invitations arrive in the next milestone), and
 *  - asserting what an attempt did or did not change, independently of the UI.
 */
let pool: pg.Pool | undefined;

export async function sql<T extends pg.QueryResultRow>(text: string, params: unknown[] = []): Promise<T[]> {
  pool ??= new pg.Pool({ connectionString: e2eDatabaseUrl(), max: 2 });
  return (await pool.query<T>(text, params)).rows;
}

export type Role = "OWNER" | "ADMIN" | "MANAGER" | "EMPLOYEE";

/** Adds an existing user (by email) to an organization (by slug). Returns the member id. */
export async function addMember(
  slug: string,
  email: string,
  role: Role,
  status: "ACTIVE" | "SUSPENDED" | "REMOVED" = "ACTIVE",
): Promise<string> {
  const [row] = await sql<{ id: string }>(
    `INSERT INTO organization_members (id, organization_id, user_id, role, status, updated_at)
     SELECT gen_random_uuid(), o.id, u.id, $3::org_role, $4::member_status, now()
       FROM organizations o, users u
      WHERE o.slug = $1 AND u.email = $2
     RETURNING id`,
    [slug, email.toLowerCase(), role, status],
  );
  if (!row) throw new Error(`Could not add ${email} to ${slug}`);
  return row.id;
}

export async function membership(slug: string, email: string) {
  const [row] = await sql<{ id: string; role: Role; status: string }>(
    `SELECT m.id, m.role, m.status
       FROM organization_members m
       JOIN organizations o ON o.id = m.organization_id
       JOIN users u ON u.id = m.user_id
      WHERE o.slug = $1 AND u.email = $2`,
    [slug, email.toLowerCase()],
  );
  return row;
}

export async function organization(slug: string) {
  const [row] = await sql<{ name: string; currency: string; brand_color: string | null; deleted: boolean }>(
    `SELECT name, currency, brand_color, deleted_at IS NOT NULL AS deleted FROM organizations WHERE slug = $1`,
    [slug],
  );
  return row;
}

export interface InvitationRow {
  id: string;
  role: Role;
  status: "PENDING" | "ACCEPTED" | "DECLINED" | "REVOKED" | "EXPIRED";
  send_count: number;
  token_hash: string;
}

/** Invitations for an address in an organization, oldest first. */
export async function invitations(slug: string, email: string): Promise<InvitationRow[]> {
  return sql<InvitationRow>(
    `SELECT i.id, i.role, i.status, i.send_count, i.token_hash
       FROM invitations i JOIN organizations o ON o.id = i.organization_id
      WHERE o.slug = $1 AND i.email = $2
      ORDER BY i.created_at`,
    [slug, email.toLowerCase()],
  );
}

/** Audit entries of an organization with a given action. */
export async function activity(slug: string, action: string) {
  return sql<{ entity_id: string; metadata: unknown }>(
    `SELECT a.entity_id, a.metadata
       FROM activity_logs a JOIN organizations o ON o.id = a.organization_id
      WHERE o.slug = $1 AND a.action = $2
      ORDER BY a.created_at`,
    [slug, action],
  );
}

/** How many organizations a user created (owner memberships, deleted organizations included). */
export async function organizationsOwnedBy(email: string): Promise<number> {
  const [row] = await sql<{ owned: number }>(
    `SELECT count(*)::int AS owned
       FROM organization_members m JOIN users u ON u.id = m.user_id
      WHERE u.email = $1 AND m.role = 'OWNER'`,
    [email.toLowerCase()],
  );
  return row?.owned ?? 0;
}

export interface ProjectRow {
  id: string;
  name: string;
  status: string;
  archived: boolean;
  lead_email: string;
}

/** A project of an organization, by name. */
export async function project(slug: string, name: string): Promise<ProjectRow | undefined> {
  const [row] = await sql<ProjectRow>(
    `SELECT p.id, p.name, p.status, p.archived_at IS NOT NULL AS archived, u.email AS lead_email
       FROM projects p
       JOIN organizations o ON o.id = p.organization_id
       JOIN organization_members m ON m.id = p.lead_member_id
       JOIN users u ON u.id = m.user_id
      WHERE o.slug = $1 AND p.name = $2`,
    [slug, name],
  );
  return row;
}

export interface TaskRow {
  id: string;
  title: string;
  status: string;
  priority: string;
  assignee_email: string | null;
}

/** Tasks of a project, oldest first. */
export async function tasks(projectId: string): Promise<TaskRow[]> {
  return sql<TaskRow>(
    `SELECT t.id, t.title, t.status, t.priority, u.email AS assignee_email
       FROM tasks t
       LEFT JOIN organization_members m ON m.id = t.assignee_member_id
       LEFT JOIN users u ON u.id = m.user_id
      WHERE t.project_id = $1
      ORDER BY t.created_at, t.id`,
    [projectId],
  );
}

/** Emails of the people on a project. */
export async function projectMembers(projectId: string): Promise<string[]> {
  const rows = await sql<{ email: string }>(
    `SELECT u.email FROM project_members pm
       JOIN organization_members m ON m.id = pm.member_id JOIN users u ON u.id = m.user_id
      WHERE pm.project_id = $1 ORDER BY u.email`,
    [projectId],
  );
  return rows.map((row) => row.email);
}

export interface DepartmentRow {
  id: string;
  name: string;
  archived: boolean;
  manager_email: string | null;
  headcount: number;
}

/** A department of an organization, by name, with its manager and active headcount. */
export async function department(slug: string, name: string): Promise<DepartmentRow | undefined> {
  const [row] = await sql<DepartmentRow>(
    `SELECT d.id, d.name, d.archived_at IS NOT NULL AS archived, u.email AS manager_email,
            (SELECT count(*)::int FROM organization_members x WHERE x.department_id = d.id AND x.status = 'ACTIVE') AS headcount
       FROM departments d
       JOIN organizations o ON o.id = d.organization_id
       LEFT JOIN organization_members m ON m.id = d.manager_member_id
       LEFT JOIN users u ON u.id = m.user_id
      WHERE o.slug = $1 AND d.name = $2`,
    [slug, name],
  );
  return row;
}

export interface WorkProfileRow {
  id: string;
  role: Role;
  status: string;
  job_title: string | null;
  department: string | null;
}

/** A member's role, status and work profile in an organization. */
export async function workProfile(slug: string, email: string): Promise<WorkProfileRow | undefined> {
  const [row] = await sql<WorkProfileRow>(
    `SELECT m.id, m.role, m.status, m.job_title, d.name AS department
       FROM organization_members m
       JOIN organizations o ON o.id = m.organization_id
       JOIN users u ON u.id = m.user_id
       LEFT JOIN departments d ON d.id = m.department_id
      WHERE o.slug = $1 AND u.email = $2`,
    [slug, email.toLowerCase()],
  );
  return row;
}

export interface InvoiceRow {
  id: string;
  number: string | null;
  status: string;
  currency: string;
  subtotal: string;
  discount: string;
  tax_amount: string;
  total: string;
  amount_paid: string;
  client_name: string | null;
  client_address: string | null;
  lines: number;
}

/** An invoice by id, with its figures as the database holds them (decimal strings). */
export async function invoice(id: string): Promise<InvoiceRow | undefined> {
  const [row] = await sql<InvoiceRow>(
    `SELECT i.id, i.number, i.status, i.currency, i.subtotal::text, i.discount::text, i.tax_amount::text, i.total::text,
            i.amount_paid::text, i.client_name, i.client_address,
            (SELECT count(*)::int FROM invoice_items x WHERE x.invoice_id = i.id) AS lines
       FROM invoices i WHERE i.id = $1`,
    [id],
  );
  return row;
}

/** Payments of an invoice, oldest first. */
export async function payments(invoiceId: string) {
  return sql<{ id: string; amount: string; currency: string; method: string; reversed: boolean }>(
    `SELECT id, amount::text, currency, method, reversed_at IS NOT NULL AS reversed FROM payments WHERE invoice_id = $1 ORDER BY created_at, id`,
    [invoiceId],
  );
}

export interface ExpenseRow {
  id: string;
  status: string;
  amount: string;
  currency: string;
  submitter_email: string;
  reviewer_email: string | null;
  rejection_reason: string | null;
  paid: boolean;
}

export async function expense(id: string): Promise<ExpenseRow | undefined> {
  const [row] = await sql<ExpenseRow>(
    `SELECT e.id, e.status, e.amount::text, e.currency, su.email AS submitter_email, ru.email AS reviewer_email,
            e.rejection_reason, e.paid_at IS NOT NULL AS paid
       FROM expenses e
       JOIN organization_members sm ON sm.id = e.submitted_by_member_id JOIN users su ON su.id = sm.user_id
       LEFT JOIN organization_members rm ON rm.id = e.reviewer_member_id LEFT JOIN users ru ON ru.id = rm.user_id
      WHERE e.id = $1`,
    [id],
  );
  return row;
}

/** A client of an organization, by name. */
export async function client(slug: string, name: string) {
  const [row] = await sql<{ id: string; name: string; archived: boolean; billing_address: string | null }>(
    `SELECT c.id, c.name, c.archived_at IS NOT NULL AS archived, c.billing_address
       FROM clients c JOIN organizations o ON o.id = c.organization_id WHERE o.slug = $1 AND c.name = $2`,
    [slug, name],
  );
  return row;
}

/**
 * Adds `count` empty draft invoices for a client, directly. Used only to make
 * a list long enough to paginate: drafts with no lines and zero totals are a
 * state the application itself produces.
 */
export async function seedDraftInvoices(slug: string, clientId: string, count: number): Promise<void> {
  await sql(
    `INSERT INTO invoices (id, organization_id, client_id, currency, created_by_member_id, created_at, updated_at)
     SELECT gen_random_uuid(), o.id, $2::uuid, o.currency, m.id, now() - (n || ' minutes')::interval, now()
       FROM organizations o
       JOIN organization_members m ON m.organization_id = o.id AND m.role = 'OWNER'
       CROSS JOIN generate_series(1, $3::int) AS n
      WHERE o.slug = $1`,
    [slug, clientId, count],
  );
}