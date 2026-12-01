import { randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  createTestPool,
  expectRejected,
  Fixtures,
  SqlState,
} from "./support/database";
import { tenantTables } from "./support/schema-contract";

/**
 * Behavioural tests: the database itself must refuse invalid states, whatever
 * the application does. Raw SQL is used so nothing in the client can help.
 */

let pool: pg.Pool;
let fixtures: Fixtures;

beforeAll(() => {
  pool = createTestPool();
  fixtures = new Fixtures(pool);
});

afterAll(async () => {
  await pool.end();
});

describe("cross-tenant references are rejected", () => {
  it("a member cannot be assigned to another organization's department", async () => {
    const { a, b } = await fixtures.twoTenants();
    const departmentA = await fixtures.department(a.id);

    await expectRejected(
      pool.query(`UPDATE organization_members SET department_id = $1 WHERE id = $2`, [
        departmentA.id,
        b.owner.id,
      ]),
      {
        code: SqlState.foreignKeyViolation,
        constraint: "organization_members_organization_id_department_id_fkey",
      },
    );
  });

  it("a member can be assigned to a department of their own organization", async () => {
    const { a } = await fixtures.twoTenants();
    const departmentA = await fixtures.department(a.id);

    const result = await pool.query(
      `UPDATE organization_members SET department_id = $1 WHERE id = $2`,
      [departmentA.id, a.owner.id],
    );
    expect(result.rowCount).toBe(1);
  });

  it("an invitation cannot name an inviter from another organization", async () => {
    const { a, b } = await fixtures.twoTenants();

    await expectRejected(
      fixtures.insertInvitation({ organizationId: b.id, invitedByMemberId: a.owner.id }),
      {
        code: SqlState.foreignKeyViolation,
        constraint: "invitations_organization_id_invited_by_member_id_fkey",
      },
    );
  });

  it("an activity log entry cannot name an actor from another organization", async () => {
    const { a, b } = await fixtures.twoTenants();

    await expectRejected(fixtures.activityLog(b.id, a.owner.id), {
      code: SqlState.foreignKeyViolation,
      constraint: "activity_logs_organization_id_actor_member_id_fkey",
    });
  });

  it("an activity log entry may have no actor (system action)", async () => {
    const { a } = await fixtures.twoTenants();
    await expect(fixtures.activityLog(a.id, null)).resolves.toBeDefined();
  });
});

describe("organization_id is immutable", () => {
  // One row per tenant-owned table, then try to move each to another tenant.
  const rowFor: Record<
    (typeof tenantTables)[number],
    (a: { id: string; owner: { id: string } }) => Promise<{ id: string }>
  > = {
    organization_members: (a) => fixtures.member(a.id),
    departments: (a) => fixtures.department(a.id),
    invitations: (a) =>
      fixtures.insertInvitation({ organizationId: a.id, invitedByMemberId: a.owner.id }),
    activity_logs: (a) => fixtures.activityLog(a.id, null),
    projects: (a) => fixtures.project(a),
    project_members: async (a) => {
      const project = await fixtures.project(a);
      const colleague = await fixtures.member(a.id);
      return fixtures.insertProjectMember({ organizationId: a.id, projectId: project.id, memberId: colleague.id });
    },
    clients: (a) => fixtures.client(a),
    invoices: (a) => fixtures.invoice(a),
    // A line of a draft: the lines of an issued invoice refuse every change.
    invoice_items: async (a) => ({ id: (await fixtures.invoice(a)).itemId }),
    payments: async (a) => fixtures.payment(a, (await fixtures.invoice(a, { issued: true })).id),
    expense_categories: (a) => fixtures.expenseCategory(a.id),
    expenses: (a) => fixtures.expense(a),
    notifications: (a) => fixtures.notification(a),
    notification_preferences: (a) => fixtures.notificationPreference(a),
    tasks: async (a) => {
      const project = await fixtures.project(a);
      return fixtures.insertTask({ organizationId: a.id, projectId: project.id, createdByMemberId: a.owner.id });
    },
  };

  it.each(tenantTables)("%s: a row cannot be moved to another organization", async (table) => {
    const { a, b } = await fixtures.twoTenants();
    const row = await rowFor[table](a);

    await expectRejected(
      pool.query(`UPDATE ${table} SET organization_id = $1 WHERE id = $2`, [b.id, row.id]),
      // activity_logs rejects every UPDATE: its append-only trigger fires
      // before the immutability trigger (same timing, alphabetical order).
      table === "activity_logs"
        ? { code: SqlState.appendOnlyViolation }
        : { code: SqlState.organizationIdImmutable, message: /is immutable/ },
    );

    const { rows } = await pool.query(
      `SELECT organization_id FROM ${table} WHERE id = $1`,
      [row.id],
    );
    expect(rows[0]?.organization_id).toBe(a.id);
  });

  it("rewriting organization_id to the same value is allowed (not a change)", async () => {
    const { a } = await fixtures.twoTenants();
    const department = await fixtures.department(a.id);

    const result = await pool.query(
      `UPDATE departments SET organization_id = $1, name = name || ' renamed' WHERE id = $2`,
      [a.id, department.id],
    );
    expect(result.rowCount).toBe(1);
  });

  it("an organization's primary key cannot be changed once it has rows (cascade is blocked)", async () => {
    const { a } = await fixtures.twoTenants();

    await expectRejected(
      pool.query(`UPDATE organizations SET id = $1 WHERE id = $2`, [randomUUID(), a.id]),
      { code: SqlState.organizationIdImmutable },
    );
  });
});

describe("invitations", () => {
  it("cannot grant the OWNER role", async () => {
    const { a } = await fixtures.twoTenants();

    await expectRejected(
      fixtures.insertInvitation({
        organizationId: a.id,
        invitedByMemberId: a.owner.id,
        role: "OWNER",
      }),
      { code: SqlState.checkViolation, constraint: "invitations_role_not_owner_check" },
    );
  });

  it.each(["ADMIN", "MANAGER", "EMPLOYEE"])("can grant the %s role", async (role) => {
    const { a } = await fixtures.twoTenants();
    await expect(
      fixtures.insertInvitation({ organizationId: a.id, invitedByMemberId: a.owner.id, role }),
    ).resolves.toBeDefined();
  });

  it("must store the email in lowercase", async () => {
    const { a } = await fixtures.twoTenants();

    await expectRejected(
      fixtures.insertInvitation({
        organizationId: a.id,
        invitedByMemberId: a.owner.id,
        email: `Mixed.Case-${randomUUID()}@Example.test`,
      }),
      { code: SqlState.checkViolation, constraint: "invitations_email_lowercase_check" },
    );
  });

  it("must have a send count of at least 1", async () => {
    const { a } = await fixtures.twoTenants();

    await expectRejected(
      fixtures.insertInvitation({
        organizationId: a.id,
        invitedByMemberId: a.owner.id,
        sendCount: 0,
      }),
      { code: SqlState.checkViolation, constraint: "invitations_send_count_check" },
    );
  });

  it("allows only one PENDING invitation per email per organization", async () => {
    const { a } = await fixtures.twoTenants();
    const email = `dup-${randomUUID()}@example.test`;
    const base = { organizationId: a.id, invitedByMemberId: a.owner.id, email };

    await fixtures.insertInvitation(base);
    await expectRejected(fixtures.insertInvitation(base), {
      code: SqlState.uniqueViolation,
      constraint: "invitations_one_pending_per_email_key",
    });
  });

  it("treats the same email in two organizations independently", async () => {
    const { a, b } = await fixtures.twoTenants();
    const email = `shared-${randomUUID()}@example.test`;

    await fixtures.insertInvitation({ organizationId: a.id, invitedByMemberId: a.owner.id, email });
    await expect(
      fixtures.insertInvitation({ organizationId: b.id, invitedByMemberId: b.owner.id, email }),
    ).resolves.toBeDefined();
  });

  it("keeps any number of non-pending invitations for the same email as history", async () => {
    const { a } = await fixtures.twoTenants();
    const email = `history-${randomUUID()}@example.test`;
    const base = { organizationId: a.id, invitedByMemberId: a.owner.id, email };

    for (const status of ["EXPIRED", "EXPIRED", "REVOKED", "DECLINED", "ACCEPTED"]) {
      await fixtures.insertInvitation({ ...base, status });
    }
    await expect(fixtures.insertInvitation(base)).resolves.toBeDefined();
  });

  it("an expired PENDING invitation blocks a naive re-invite, and the transactional flow resolves it", async () => {
    const { a } = await fixtures.twoTenants();
    const email = `expired-${randomUUID()}@example.test`;
    const base = { organizationId: a.id, invitedByMemberId: a.owner.id, email };
    const stale = await fixtures.insertInvitation({ ...base, expiresIn: "-1 day" });

    // The hazard: the row is expired by time but still PENDING.
    await expectRejected(fixtures.insertInvitation(base), {
      code: SqlState.uniqueViolation,
      constraint: "invitations_one_pending_per_email_key",
    });

    // The approved flow: lock (organization, email), expire stale rows, insert.
    const client = await pool.connect();
    const freshId = randomUUID();
    try {
      await client.query("BEGIN");
      await client.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [
        `${a.id}:${email}`,
      ]);
      const expired = await client.query(
        `UPDATE invitations SET status = 'EXPIRED', updated_at = now()
          WHERE organization_id = $1 AND email = $2
            AND status = 'PENDING' AND expires_at <= now()`,
        [a.id, email],
      );
      expect(expired.rowCount).toBe(1);
      await client.query(
        `INSERT INTO invitations
           (id, organization_id, email, role, token_hash, expires_at, invited_by_member_id, updated_at)
         VALUES ($1, $2, $3, 'EMPLOYEE', $4, now() + interval '7 days', $5, now())`,
        [freshId, a.id, email, `hash-${randomUUID()}`, a.owner.id],
      );
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }

    const { rows } = await pool.query<{ id: string; status: string }>(
      `SELECT id, status FROM invitations WHERE organization_id = $1 AND email = $2`,
      [a.id, email],
    );
    expect(Object.fromEntries(rows.map((row) => [row.id, row.status]))).toEqual({
      [stale.id]: "EXPIRED",
      [freshId]: "PENDING",
    });
  });

  it("two concurrent accepts of one invitation produce exactly one acceptance", async () => {
    const { a } = await fixtures.twoTenants();
    const invitation = await fixtures.insertInvitation({
      organizationId: a.id,
      invitedByMemberId: a.owner.id,
    });
    const accept = () =>
      pool.query(
        `UPDATE invitations SET status = 'ACCEPTED', responded_at = now(), updated_at = now()
          WHERE token_hash = $1 AND status = 'PENDING' AND expires_at > now()`,
        [invitation.tokenHash],
      );

    const results = await Promise.all([accept(), accept(), accept()]);
    expect(results.map((result) => result.rowCount).sort()).toEqual([0, 0, 1]);
  });

  it("an expired invitation cannot be accepted", async () => {
    const { a } = await fixtures.twoTenants();
    const invitation = await fixtures.insertInvitation({
      organizationId: a.id,
      invitedByMemberId: a.owner.id,
      expiresIn: "-1 minute",
    });

    const result = await pool.query(
      `UPDATE invitations SET status = 'ACCEPTED'
        WHERE token_hash = $1 AND status = 'PENDING' AND expires_at > now()`,
      [invitation.tokenHash],
    );
    expect(result.rowCount).toBe(0);
  });
});

describe("organizations", () => {
  // Inserted together with an owner, in one transaction: an organization
  // without one cannot be committed. A CHECK violation still surfaces from
  // the first statement, before the owner is ever inserted.
  const insertOrganization = (columns: Record<string, unknown>) => fixtures.organization(columns);

  it.each([
    ["uppercase", "Acme"],
    ["spaces", "acme inc"],
    ["underscore", "acme_inc"],
    ["leading hyphen", "-acme"],
    ["trailing hyphen", "acme-"],
    ["too short", "ab"],
    ["too long", "a".repeat(49)],
    ["path traversal", "../admin"],
    ["empty", ""],
  ])("rejects a slug with %s", async (_label, slug) => {
    await expectRejected(insertOrganization({ slug }), {
      code: SqlState.checkViolation,
      constraint: "organizations_slug_format_check",
    });
  });

  // The test database is rebuilt for every run, so fixed slugs cannot collide.
  // "abc" (3) and 48 x "a" are the exact length boundaries.
  it.each(["abc", "acme-inc", "a1b", "0-0", "a".repeat(48)])("accepts the slug %s", async (slug) => {
    const result = await insertOrganization({ slug });
    expect(result.slug).toBe(slug);
  });

  it("rejects a duplicate slug", async () => {
    const organization = await fixtures.organization();
    await expectRejected(insertOrganization({ slug: organization.slug }), {
      code: SqlState.uniqueViolation,
      constraint: "organizations_slug_key",
    });
  });

  it.each(["red", "#fff", "#12345g", "123456", "#1234567"])("rejects the brand colour %s", async (color) => {
    await expectRejected(insertOrganization({ brand_color: color }), {
      code: SqlState.checkViolation,
      constraint: "organizations_brand_color_format_check",
    });
  });

  it.each(["#4f46e5", "#FFFFFF", null])("accepts the brand colour %s", async (color) => {
    await expect(insertOrganization({ brand_color: color })).resolves.toBeDefined();
  });

  it.each(["usd", "US", "U$D"])("rejects the currency %s", async (currency) => {
    await expectRejected(insertOrganization({ currency }), {
      code: SqlState.checkViolation,
      constraint: "organizations_currency_format_check",
    });
  });

  it("rejects a next invoice number below 1", async () => {
    await expectRejected(insertOrganization({ next_invoice_number: 0 }), {
      code: SqlState.checkViolation,
      constraint: "organizations_next_invoice_number_check",
    });
  });

  it("applies the documented defaults", async () => {
    const organization = await fixtures.organization();
    const { rows } = await pool.query(
      `SELECT currency, timezone, next_invoice_number, deleted_at FROM organizations WHERE id = $1`,
      [organization.id],
    );
    expect(rows[0]).toEqual({
      currency: "USD",
      timezone: "UTC",
      next_invoice_number: 1,
      deleted_at: null,
    });
  });

  it("cannot be hard-deleted while it has members", async () => {
    const { a } = await fixtures.twoTenants();
    await expectRejected(pool.query(`DELETE FROM organizations WHERE id = $1`, [a.id]), {
      code: SqlState.foreignKeyViolation,
      constraint: "organization_members_organization_id_fkey",
    });
  });
});

describe("memberships", () => {
  it("a user can belong to several organizations", async () => {
    const { a, b } = await fixtures.twoTenants();
    const user = await fixtures.user();
    const join = (organizationId: string, role: string) =>
      pool.query(
        `INSERT INTO organization_members (id, organization_id, user_id, role, updated_at)
         VALUES ($1, $2, $3, $4, now())`,
        [randomUUID(), organizationId, user.id, role],
      );

    await join(a.id, "EMPLOYEE");
    await expect(join(b.id, "ADMIN")).resolves.toBeDefined();
  });

  it("a user cannot have two memberships in the same organization", async () => {
    const { a } = await fixtures.twoTenants();

    await expectRejected(
      pool.query(
        `INSERT INTO organization_members (id, organization_id, user_id, role, updated_at)
         VALUES ($1, $2, $3, 'EMPLOYEE', now())`,
        [randomUUID(), a.id, a.owner.userId],
      ),
      {
        code: SqlState.uniqueViolation,
        constraint: "organization_members_organization_id_user_id_key",
      },
    );
  });

  it("a member cannot be hard-deleted once they sent an invitation (history is kept)", async () => {
    const { a } = await fixtures.twoTenants();
    await fixtures.insertInvitation({ organizationId: a.id, invitedByMemberId: a.owner.id });

    await expectRejected(
      pool.query(`DELETE FROM organization_members WHERE id = $1`, [a.owner.id]),
      {
        code: SqlState.foreignKeyViolation,
        constraint: "invitations_organization_id_invited_by_member_id_fkey",
      },
    );
  });

  it("a department with members cannot be deleted", async () => {
    const { a } = await fixtures.twoTenants();
    const department = await fixtures.department(a.id);
    await pool.query(`UPDATE organization_members SET department_id = $1 WHERE id = $2`, [
      department.id,
      a.owner.id,
    ]);

    await expectRejected(pool.query(`DELETE FROM departments WHERE id = $1`, [department.id]), {
      code: SqlState.foreignKeyViolation,
      constraint: "organization_members_organization_id_department_id_fkey",
    });
  });

  it("department names are unique within an organization but not across organizations", async () => {
    const { a, b } = await fixtures.twoTenants();
    const department = await fixtures.department(a.id);
    const insert = (organizationId: string) =>
      pool.query(
        `INSERT INTO departments (id, organization_id, name, updated_at) VALUES ($1, $2, $3, now())`,
        [randomUUID(), organizationId, department.name],
      );

    await expectRejected(insert(a.id), {
      code: SqlState.uniqueViolation,
      constraint: "departments_organization_id_name_key",
    });
    await expect(insert(b.id)).resolves.toBeDefined();
  });
});

describe("users", () => {
  it("a user with a membership cannot be hard-deleted", async () => {
    const { a } = await fixtures.twoTenants();
    await expectRejected(pool.query(`DELETE FROM users WHERE id = $1`, [a.owner.userId]), {
      code: SqlState.foreignKeyViolation,
      constraint: "organization_members_user_id_fkey",
    });
  });

  it("deleting a user without memberships removes their sessions and accounts", async () => {
    const user = await fixtures.user();
    await pool.query(
      `INSERT INTO sessions (id, token, user_id, expires_at, updated_at)
       VALUES ($1, $2, $3, now() + interval '7 days', now())`,
      [randomUUID(), `token-${randomUUID()}`, user.id],
    );
    await pool.query(
      `INSERT INTO accounts (id, user_id, provider_id, account_id, updated_at)
       VALUES ($1, $2, 'credential', $3, now())`,
      [randomUUID(), user.id, user.id],
    );

    await pool.query(`DELETE FROM users WHERE id = $1`, [user.id]);

    const { rows } = await pool.query(
      `SELECT (SELECT count(*) FROM sessions WHERE user_id = $1)::int AS sessions,
              (SELECT count(*) FROM accounts WHERE user_id = $1)::int AS accounts`,
      [user.id],
    );
    expect(rows[0]).toEqual({ sessions: 0, accounts: 0 });
  });

  it("emails are unique", async () => {
    const user = await fixtures.user();
    await expectRejected(
      pool.query(
        `INSERT INTO users (id, name, email, updated_at) VALUES ($1, 'Dup', $2, now())`,
        [randomUUID(), user.email],
      ),
      { code: SqlState.uniqueViolation, constraint: "users_email_key" },
    );
  });
});

describe("activity log is append-only", () => {
  it("rejects UPDATE", async () => {
    const { a } = await fixtures.twoTenants();
    const entry = await fixtures.activityLog(a.id, a.owner.id);

    await expectRejected(
      pool.query(`UPDATE activity_logs SET action = 'tampered' WHERE id = $1`, [entry.id]),
      { code: SqlState.appendOnlyViolation, message: /append-only/ },
    );
  });

  it("rejects DELETE", async () => {
    const { a } = await fixtures.twoTenants();
    const entry = await fixtures.activityLog(a.id, a.owner.id);

    await expectRejected(pool.query(`DELETE FROM activity_logs WHERE id = $1`, [entry.id]), {
      code: SqlState.appendOnlyViolation,
      message: /append-only/,
    });
  });

  it("rejects TRUNCATE, including TRUNCATE ... CASCADE from a parent table", async () => {
    const { a } = await fixtures.twoTenants();
    await fixtures.activityLog(a.id, a.owner.id);

    await expectRejected(pool.query(`TRUNCATE activity_logs`), {
      code: SqlState.appendOnlyViolation,
      message: /append-only/,
    });
    await expectRejected(pool.query(`TRUNCATE organizations CASCADE`), {
      code: SqlState.appendOnlyViolation,
      message: /append-only/,
    });
  });

  it("leaves the entry intact after every rejected attempt", async () => {
    const { a } = await fixtures.twoTenants();
    const entry = await fixtures.activityLog(a.id, a.owner.id);

    await pool.query(`UPDATE activity_logs SET action = 'x' WHERE id = $1`, [entry.id]).catch(() => {});
    await pool.query(`DELETE FROM activity_logs WHERE id = $1`, [entry.id]).catch(() => {});

    const { rows } = await pool.query(
      `SELECT action, metadata FROM activity_logs WHERE id = $1`,
      [entry.id],
    );
    expect(rows).toEqual([{ action: "test.created", metadata: {} }]);
  });
});
