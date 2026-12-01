import { randomUUID } from "node:crypto";

import pg from "pg";
import { expect } from "vitest";

import { NexusSqlState } from "@/server/db/sqlstate";

import { resolveTestDatabaseUrl } from "./test-database";

/**
 * SQLSTATE codes the tests assert on. PostgreSQL 17 reports an ON DELETE
 * RESTRICT violation as 23503, the same code as any other foreign-key
 * violation, so the tests identify those by constraint name.
 */
export const SqlState = {
  foreignKeyViolation: "23503",
  uniqueViolation: "23505",
  checkViolation: "23514",
  ...NexusSqlState,
} as const;

export function createTestPool(): pg.Pool {
  return new pg.Pool({ connectionString: resolveTestDatabaseUrl(), max: 4 });
}

/**
 * Asserts that a statement is rejected by the database with the given
 * SQLSTATE and, when the error names one, the given constraint.
 */
export async function expectRejected(
  statement: Promise<unknown>,
  expected: { code: string; constraint?: string; message?: RegExp },
): Promise<void> {
  let caught: unknown;
  try {
    await statement;
  } catch (error) {
    caught = error;
  }
  expect(caught, "expected the database to reject the statement").toBeInstanceOf(
    pg.DatabaseError,
  );
  const error = caught as pg.DatabaseError;
  expect(error.code).toBe(expected.code);
  if (expected.constraint) expect(error.constraint).toBe(expected.constraint);
  if (expected.message) expect(error.message).toMatch(expected.message);
}

/**
 * Minimal raw-SQL fixtures. They bypass Prisma on purpose: these tests are
 * about what the database itself accepts, independent of any client.
 * Values are unique per call, so tests never need to clean up after each
 * other (the database is rebuilt at the start of every run).
 */
export class Fixtures {
  constructor(private readonly pool: pg.Pool) {}

  private static unique(): string {
    return randomUUID().replaceAll("-", "").slice(0, 12);
  }

  async user(): Promise<{ id: string; email: string }> {
    const id = randomUUID();
    const email = `user-${Fixtures.unique()}@example.test`;
    await this.pool.query(
      `INSERT INTO users (id, name, email, updated_at) VALUES ($1, 'Test User', $2, now())`,
      [id, email],
    );
    return { id, email };
  }

  /**
   * An organization with its owner. The two rows are inserted in one
   * transaction, because the database refuses to commit an organization
   * that has no active owner.
   */
  async organization(
    columns: Record<string, unknown> = {},
  ): Promise<{ id: string; slug: string; owner: { id: string; userId: string } }> {
    const user = await this.user();
    const values: Record<string, unknown> = {
      id: randomUUID(),
      name: "Test Org",
      slug: `org-${Fixtures.unique()}`,
      ...columns,
    };
    const names = Object.keys(values);
    const ownerId = randomUUID();

    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        `INSERT INTO organizations (${names.join(", ")}, updated_at)
         VALUES (${names.map((_, index) => `$${index + 1}`).join(", ")}, now())`,
        Object.values(values),
      );
      await client.query(
        `INSERT INTO organization_members (id, organization_id, user_id, role, updated_at)
         VALUES ($1, $2, $3, 'OWNER', now())`,
        [ownerId, values.id, user.id],
      );
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
    return { id: values.id as string, slug: values.slug as string, owner: { id: ownerId, userId: user.id } };
  }

  async member(
    organizationId: string,
    role: "OWNER" | "ADMIN" | "MANAGER" | "EMPLOYEE" = "EMPLOYEE",
  ): Promise<{ id: string; userId: string }> {
    const user = await this.user();
    const id = randomUUID();
    await this.pool.query(
      `INSERT INTO organization_members (id, organization_id, user_id, role, updated_at)
       VALUES ($1, $2, $3, $4, now())`,
      [id, organizationId, user.id, role],
    );
    return { id, userId: user.id };
  }

  async department(
    organizationId: string,
    columns: { name?: string; description?: string | null; managerMemberId?: string | null; archived?: boolean } = {},
  ): Promise<{ id: string; name: string }> {
    const id = randomUUID();
    const name = columns.name ?? `Dept ${Fixtures.unique()}`;
    await this.pool.query(
      `INSERT INTO departments (id, organization_id, name, description, manager_member_id, archived_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, now())`,
      [id, organizationId, name, columns.description ?? null, columns.managerMemberId ?? null, columns.archived ? new Date() : null],
    );
    return { id, name };
  }

  /** Returns the pending INSERT so callers can assert it is rejected. */
  insertInvitation(input: {
    organizationId: string;
    invitedByMemberId: string;
    email?: string;
    role?: string;
    status?: string;
    expiresIn?: string;
    sendCount?: number;
  }): Promise<{ id: string; tokenHash: string }> {
    const id = randomUUID();
    const tokenHash = `hash-${randomUUID()}`;
    return this.pool
      .query(
        `INSERT INTO invitations
           (id, organization_id, email, role, token_hash, status, expires_at,
            invited_by_member_id, send_count, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, now() + $7::interval, $8, $9, now())`,
        [
          id,
          input.organizationId,
          input.email ?? `invitee-${Fixtures.unique()}@example.test`,
          input.role ?? "EMPLOYEE",
          tokenHash,
          input.status ?? "PENDING",
          input.expiresIn ?? "7 days",
          input.invitedByMemberId,
          input.sendCount ?? 1,
        ],
      )
      .then(() => ({ id, tokenHash }));
  }

  async activityLog(
    organizationId: string,
    actorMemberId: string | null,
  ): Promise<{ id: string }> {
    const id = randomUUID();
    await this.pool.query(
      `INSERT INTO activity_logs (id, organization_id, actor_member_id, action, entity_type)
       VALUES ($1, $2, $3, 'test.created', 'test')`,
      [id, organizationId, actorMemberId],
    );
    return { id };
  }

  /** Returns the pending INSERT so callers can assert it is rejected. */
  insertProject(input: {
    organizationId: string;
    leadMemberId: string;
    createdByMemberId?: string;
    name?: string;
    startDate?: string;
    dueDate?: string | null;
    /** For tests of the invariant itself: leave the lead off the project. */
    withoutLeadMembership?: boolean;
  }): Promise<{ id: string }> {
    const id = randomUUID();
    // The project and its lead's membership go in one transaction: the
    // database refuses to commit a project whose lead is not on it.
    return this.transaction(async (client) => {
      await client.query(
        `INSERT INTO projects
           (id, organization_id, name, start_date, due_date, lead_member_id, created_by_member_id, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, now())`,
        [
          id,
          input.organizationId,
          input.name ?? `Project ${Fixtures.unique()}`,
          input.startDate ?? "2026-12-01",
          input.dueDate ?? null,
          input.leadMemberId,
          input.createdByMemberId ?? input.leadMemberId,
        ],
      );
      if (!input.withoutLeadMembership) {
        await client.query(
          `INSERT INTO project_members (id, organization_id, project_id, member_id, added_by_member_id)
           VALUES ($1, $2, $3, $4, $4)`,
          [randomUUID(), input.organizationId, id, input.leadMemberId],
        );
      }
      return { id };
    });
  }

  /** Runs statements in one transaction on one connection. Errors, including those raised at COMMIT, propagate. */
  async transaction<T>(work: (client: pg.PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const result = await work(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  insertProjectMember(input: {
    organizationId: string;
    projectId: string;
    memberId: string;
    addedByMemberId?: string;
  }): Promise<{ id: string }> {
    const id = randomUUID();
    return this.pool
      .query(
        `INSERT INTO project_members (id, organization_id, project_id, member_id, added_by_member_id)
         VALUES ($1, $2, $3, $4, $5)`,
        [id, input.organizationId, input.projectId, input.memberId, input.addedByMemberId ?? input.memberId],
      )
      .then(() => ({ id }));
  }

  insertTask(input: {
    organizationId: string;
    projectId: string;
    createdByMemberId: string;
    assigneeMemberId?: string | null;
    title?: string;
    status?: string;
    completedAt?: string | null;
  }): Promise<{ id: string }> {
    const id = randomUUID();
    return this.pool
      .query(
        `INSERT INTO tasks
           (id, organization_id, project_id, title, status, assignee_member_id, created_by_member_id,
            completed_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, now())`,
        [
          id,
          input.organizationId,
          input.projectId,
          input.title ?? `Task ${Fixtures.unique()}`,
          input.status ?? "TODO",
          input.assigneeMemberId ?? null,
          input.createdByMemberId,
          input.completedAt ?? null,
        ],
      )
      .then(() => ({ id }));
  }

  /** A project led by the organization's owner, who is also on it. */
  project(organization: { id: string; owner: { id: string } }): Promise<{ id: string }> {
    return this.insertProject({ organizationId: organization.id, leadMemberId: organization.owner.id });
  }

  async client(organization: { id: string; owner: { id: string } }, columns: { name?: string; archived?: boolean } = {}): Promise<{ id: string }> {
    const id = randomUUID();
    await this.pool.query(
      `INSERT INTO clients (id, organization_id, name, archived_at, created_by_member_id, updated_at) VALUES ($1, $2, $3, $4, $5, now())`,
      [id, organization.id, columns.name ?? `Client ${Fixtures.unique()}`, columns.archived ? new Date() : null, organization.owner.id],
    );
    return { id };
  }

  /**
   * An invoice with one line of 100.00 USD, as a draft or issued.
   * Inserted in one transaction: the database reconciles an invoice with its
   * lines at COMMIT.
   */
  async invoice(
    organization: { id: string; owner: { id: string } },
    options: { issued?: boolean; clientId?: string } = {},
  ): Promise<{ id: string; clientId: string; itemId: string; number: string | null }> {
    const clientId = options.clientId ?? (await this.client(organization)).id;
    const id = randomUUID();
    const itemId = randomUUID();
    const number = options.issued ? `INV-2026-${String(Math.floor(Math.random() * 900000) + 100000)}${Fixtures.unique().replace(/\D/g, "").slice(0, 4).padEnd(4, "0")}` : null;
    await this.transaction(async (client) => {
      await client.query(
        `INSERT INTO invoices (id, organization_id, client_id, currency, status, subtotal, total, created_by_member_id, updated_at)
         VALUES ($1, $2, $3, 'USD', 'DRAFT', 100, 100, $4, now())`,
        [id, organization.id, clientId, organization.owner.id],
      );
      await client.query(
        `INSERT INTO invoice_items (id, organization_id, invoice_id, position, description, quantity, unit_price, line_total)
         VALUES ($1, $2, $3, 1, 'Work', 1, 100, 100)`,
        [itemId, organization.id, id],
      );
      if (options.issued) {
        await client.query(
          `UPDATE invoices SET status = 'ISSUED', number = $2, issued_at = now(), issue_date = '2026-12-01', due_date = '2026-12-31',
                  client_name = 'Snapshot Client' WHERE id = $1`,
          [id, number],
        );
      }
    });
    return { id, clientId, itemId, number };
  }

  /** A payment against an issued invoice, with the invoice updated to match, in one transaction. */
  async payment(organization: { id: string; owner: { id: string } }, invoiceId: string, amount = 40): Promise<{ id: string }> {
    const id = randomUUID();
    await this.transaction(async (client) => {
      await client.query(
        `INSERT INTO payments (id, organization_id, invoice_id, currency, amount, paid_on, method, recorded_by_member_id)
         VALUES ($1, $2, $3, 'USD', $4, '2026-12-02', 'CASH', $5)`,
        [id, organization.id, invoiceId, amount, organization.owner.id],
      );
      await client.query(
        `UPDATE invoices SET amount_paid = amount_paid + $2,
                status = (CASE WHEN amount_paid + $2 >= total THEN 'PAID' ELSE 'PARTIALLY_PAID' END)::invoice_status WHERE id = $1`,
        [invoiceId, amount],
      );
    });
    return { id };
  }

  async expenseCategory(organizationId: string, columns: { name?: string; archived?: boolean } = {}): Promise<{ id: string }> {
    const id = randomUUID();
    await this.pool.query(`INSERT INTO expense_categories (id, organization_id, name, archived_at, updated_at) VALUES ($1, $2, $3, $4, now())`, [
      id,
      organizationId,
      columns.name ?? `Category ${Fixtures.unique()}`,
      columns.archived ? new Date() : null,
    ]);
    return { id };
  }

  async expense(organization: { id: string; owner: { id: string } }, submitterMemberId?: string): Promise<{ id: string; categoryId: string }> {
    const categoryId = (await this.expenseCategory(organization.id)).id;
    const id = randomUUID();
    await this.pool.query(
      `INSERT INTO expenses (id, organization_id, title, amount, currency, category_id, expense_date, submitted_by_member_id, updated_at)
       VALUES ($1, $2, 'Taxi', 25, 'USD', $3, '2026-12-01', $4, now())`,
      [id, organization.id, categoryId, submitterMemberId ?? organization.owner.id],
    );
    return { id, categoryId };
  }

  /** An unread notification to a member (the owner by default), about an arbitrary record. */
  async notification(
    organization: { id: string; owner: { id: string } },
    columns: { recipientMemberId?: string; actorMemberId?: string | null; type?: string; entityId?: string; entityType?: string; title?: string } = {},
  ): Promise<{ id: string; entityId: string }> {
    const id = randomUUID();
    const entityId = columns.entityId ?? randomUUID();
    await this.pool.query(
      `INSERT INTO notifications (id, organization_id, recipient_member_id, actor_member_id, type, title, entity_type, entity_id)
       VALUES ($1, $2, $3, $4, $5::notification_type, $6, $7, $8)`,
      [
        id,
        organization.id,
        columns.recipientMemberId ?? organization.owner.id,
        columns.actorMemberId ?? null,
        columns.type ?? "TASK_ASSIGNED",
        columns.title ?? "A notification",
        columns.entityType ?? "task",
        entityId,
      ],
    );
    return { id, entityId };
  }

  async notificationPreference(organization: { id: string; owner: { id: string } }, category = "WORK", enabled = false): Promise<{ id: string }> {
    const id = randomUUID();
    await this.pool.query(
      `INSERT INTO notification_preferences (id, organization_id, member_id, category, enabled, updated_at)
       VALUES ($1, $2, $3, $4::notification_category, $5, now())`,
      [id, organization.id, organization.owner.id, category, enabled],
    );
    return { id };
  }

  /** Two unrelated organizations, each with an owner. */
  async twoTenants() {
    const [a, b] = await Promise.all([this.organization(), this.organization()]);
    return { a, b };
  }
}
