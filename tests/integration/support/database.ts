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

  async department(organizationId: string): Promise<{ id: string; name: string }> {
    const id = randomUUID();
    const name = `Dept ${Fixtures.unique()}`;
    await this.pool.query(
      `INSERT INTO departments (id, organization_id, name, updated_at) VALUES ($1, $2, $3, now())`,
      [id, organizationId, name],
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

  /** Two unrelated organizations, each with an owner. */
  async twoTenants() {
    const [a, b] = await Promise.all([this.organization(), this.organization()]);
    return { a, b };
  }
}
