import { randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createTestPool, expectRejected, Fixtures, SqlState } from "./support/database";

/**
 * What the database itself guarantees about departments and work profiles,
 * whoever writes to it. Raw SQL on purpose: no service, no Prisma.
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

const fk = (constraint: string) => ({ code: SqlState.foreignKeyViolation, constraint });
const check = (constraint: string) => ({ code: SqlState.checkViolation, constraint });
const MANAGER_NOT_ACTIVE = { code: SqlState.departmentManagerNotActive };
const ARCHIVED_IN_USE = { code: SqlState.archivedDepartmentInUse };

const setStatus = (client: pg.Pool | pg.PoolClient, memberId: string, status: string) =>
  client.query(`UPDATE organization_members SET status = $2::member_status WHERE id = $1`, [memberId, status]);
const assign = (client: pg.Pool | pg.PoolClient, memberId: string, departmentId: string | null) =>
  client.query(`UPDATE organization_members SET department_id = $2 WHERE id = $1`, [memberId, departmentId]);
const setManager = (client: pg.Pool | pg.PoolClient, departmentId: string, memberId: string | null) =>
  client.query(`UPDATE departments SET manager_member_id = $2 WHERE id = $1`, [departmentId, memberId]);
const archive = (client: pg.Pool | pg.PoolClient, departmentId: string, archived = true) =>
  client.query(`UPDATE departments SET archived_at = $2 WHERE id = $1`, [departmentId, archived ? new Date() : null]);
const row = async (table: string, id: string) => (await pool.query(`SELECT * FROM ${table} WHERE id = $1`, [id])).rows[0];
const lockWaiters = async () =>
  (await pool.query(`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`)).rows[0].n;

describe("department names", () => {
  it("are unique within an organization ignoring case, and free across organizations", async () => {
    const { a, b } = await fixtures.twoTenants();
    const name = `Finance ${randomUUID().slice(0, 6)}`;
    await fixtures.department(a.id, { name });

    for (const variant of [name, name.toUpperCase(), name.toLowerCase()]) {
      await expectRejected(fixtures.department(a.id, { name: variant }), { code: SqlState.uniqueViolation });
    }
    // Renaming another department into a clash is refused too.
    const other = await fixtures.department(a.id);
    await expectRejected(pool.query(`UPDATE departments SET name = $1 WHERE id = $2`, [name.toUpperCase(), other.id]), {
      code: SqlState.uniqueViolation,
      constraint: "departments_organization_id_lower_name_key",
    });
    // The same name in another organization is fine.
    await expect(fixtures.department(b.id, { name })).resolves.toBeDefined();
  });

  it("the case-insensitive index exists and starts with the organization", async () => {
    const { rows } = await pool.query(`SELECT indexdef FROM pg_indexes WHERE indexname = 'departments_organization_id_lower_name_key'`);
    expect(rows[0]?.indexdef).toMatch(/UNIQUE INDEX .* \(organization_id, lower\(name\)\)/);
  });

  it("must be real and bounded; descriptions and job titles are bounded too", async () => {
    const { a } = await fixtures.twoTenants();
    const member = await fixtures.member(a.id);

    await expectRejected(fixtures.department(a.id, { name: "" }), check("departments_name_check"));
    await expectRejected(fixtures.department(a.id, { name: "   " }), check("departments_name_check"));
    await expectRejected(fixtures.department(a.id, { name: "x".repeat(81) }), check("departments_name_check"));
    await expect(fixtures.department(a.id, { name: "x".repeat(80) })).resolves.toBeDefined();
    await expectRejected(fixtures.department(a.id, { description: "x".repeat(2001) }), check("departments_description_check"));

    const title = (value: string | null) => pool.query(`UPDATE organization_members SET job_title = $2 WHERE id = $1`, [member.id, value]);
    await expectRejected(title(""), check("organization_members_job_title_check"));
    await expectRejected(title("  "), check("organization_members_job_title_check"));
    await expectRejected(title("x".repeat(121)), check("organization_members_job_title_check"));
    await expect(title("x".repeat(120))).resolves.toBeDefined();
    await expect(title(null)).resolves.toBeDefined();
  });
});

describe("departments cannot reach into another organization", () => {
  it("a member cannot be assigned to another organization's department", async () => {
    const { a, b } = await fixtures.twoTenants();
    const foreign = await fixtures.department(b.id);
    const member = await fixtures.member(a.id);

    await expectRejected(assign(pool, member.id, foreign.id), fk("organization_members_organization_id_department_id_fkey"));
    expect((await row("organization_members", member.id)).department_id).toBeNull();
  });

  it("a department's manager cannot be a member of another organization", async () => {
    const { a, b } = await fixtures.twoTenants();
    const department = await fixtures.department(a.id);

    await expectRejected(setManager(pool, department.id, b.owner.id), fk("departments_organization_id_manager_member_id_fkey"));
    await expectRejected(fixtures.department(a.id, { managerMemberId: b.owner.id }), fk("departments_organization_id_manager_member_id_fkey"));
    await expectRejected(setManager(pool, department.id, randomUUID()), fk("departments_organization_id_manager_member_id_fkey"));
    expect((await row("departments", department.id)).manager_member_id).toBeNull();
  });

  it("a department cannot be moved to another organization, with or without its people", async () => {
    const { a, b } = await fixtures.twoTenants();
    const department = await fixtures.department(a.id);

    await expectRejected(pool.query(`UPDATE departments SET organization_id = $1 WHERE id = $2`, [b.id, department.id]), {
      code: SqlState.organizationIdImmutable,
    });
  });
});

describe("nothing is orphaned by a delete", () => {
  it("a department with members assigned cannot be deleted; an empty one can", async () => {
    const { a } = await fixtures.twoTenants();
    const department = await fixtures.department(a.id);
    const member = await fixtures.member(a.id);
    await assign(pool, member.id, department.id);

    await expectRejected(pool.query(`DELETE FROM departments WHERE id = $1`, [department.id]), fk("organization_members_organization_id_department_id_fkey"));
    await assign(pool, member.id, null);
    await expect(pool.query(`DELETE FROM departments WHERE id = $1`, [department.id])).resolves.toBeDefined();
  });

  it("a member who manages a department cannot be deleted", async () => {
    const { a } = await fixtures.twoTenants();
    const manager = await fixtures.member(a.id);
    await fixtures.department(a.id, { managerMemberId: manager.id });

    await expectRejected(pool.query(`DELETE FROM organization_members WHERE id = $1`, [manager.id]), fk("departments_organization_id_manager_member_id_fkey"));
  });
});

describe("a department's manager is an active member", () => {
  it.each(["SUSPENDED", "REMOVED"])("a %s member cannot be made manager, at creation or later", async (status) => {
    const { a } = await fixtures.twoTenants();
    const member = await fixtures.member(a.id);
    await setStatus(pool, member.id, status);
    const department = await fixtures.department(a.id);

    await expectRejected(setManager(pool, department.id, member.id), MANAGER_NOT_ACTIVE);
    await expectRejected(fixtures.department(a.id, { managerMemberId: member.id }), MANAGER_NOT_ACTIVE);
    expect((await row("departments", department.id)).manager_member_id).toBeNull();
  });

  it.each(["SUSPENDED", "REMOVED"])("a member who manages a department cannot become %s", async (status) => {
    const { a } = await fixtures.twoTenants();
    const manager = await fixtures.member(a.id);
    await fixtures.department(a.id, { managerMemberId: manager.id });

    await expectRejected(setStatus(pool, manager.id, status), MANAGER_NOT_ACTIVE);
    expect((await row("organization_members", manager.id)).status).toBe("ACTIVE");
  });

  it("a manager can be suspended if their departments are released in the same transaction, in either order", async () => {
    const { a } = await fixtures.twoTenants();
    for (const suspendFirst of [true, false]) {
      const manager = await fixtures.member(a.id);
      const [first, second] = await Promise.all([
        fixtures.department(a.id, { managerMemberId: manager.id }),
        fixtures.department(a.id, { managerMemberId: manager.id }),
      ]);

      await fixtures.transaction(async (client) => {
        if (suspendFirst) await setStatus(client, manager.id, "SUSPENDED");
        await setManager(client, first.id, null);
        await setManager(client, second.id, a.owner.id);
        if (!suspendFirst) await setStatus(client, manager.id, "SUSPENDED");
      });

      expect((await row("organization_members", manager.id)).status).toBe("SUSPENDED");
      expect((await row("departments", first.id)).manager_member_id).toBeNull();
      expect((await row("departments", second.id)).manager_member_id).toBe(a.owner.id);
    }
  });

  it("releasing only some of their departments is refused at COMMIT and changes nothing", async () => {
    const { a } = await fixtures.twoTenants();
    const manager = await fixtures.member(a.id);
    const [first, second] = await Promise.all([
      fixtures.department(a.id, { managerMemberId: manager.id }),
      fixtures.department(a.id, { managerMemberId: manager.id }),
    ]);

    await expectRejected(
      fixtures.transaction(async (client) => {
        await setManager(client, first.id, null);
        await setStatus(client, manager.id, "SUSPENDED");
      }),
      MANAGER_NOT_ACTIVE,
    );

    expect((await row("organization_members", manager.id)).status).toBe("ACTIVE");
    expect((await row("departments", first.id)).manager_member_id).toBe(manager.id);
    expect((await row("departments", second.id)).manager_member_id).toBe(manager.id);
  });

  it("suspending a member while a transaction is making them manager: the later commit is refused", async () => {
    const { a } = await fixtures.twoTenants();
    const member = await fixtures.member(a.id);
    const department = await fixtures.department(a.id);
    const appointer = await pool.connect();
    try {
      await appointer.query("BEGIN");
      await setManager(appointer, department.id, member.id);
      // Meanwhile, committed at once: the member is suspended. They manage nothing that is committed.
      await setStatus(pool, member.id, "SUSPENDED");

      await expectRejected(appointer.query("COMMIT"), MANAGER_NOT_ACTIVE);
    } finally {
      await appointer.query("ROLLBACK").catch(() => undefined);
      appointer.release();
    }
    expect((await row("departments", department.id)).manager_member_id).toBeNull();
  });

  it("making a member manager while a transaction is suspending them waits for it, then is refused", async () => {
    const { a } = await fixtures.twoTenants();
    const member = await fixtures.member(a.id);
    const department = await fixtures.department(a.id);
    const suspender = await pool.connect();
    try {
      await suspender.query("BEGIN");
      await setStatus(suspender, member.id, "SUSPENDED");

      const appoint = setManager(pool, department.id, member.id);
      const settled = appoint.then(() => "committed", (error: pg.DatabaseError) => error.code);
      await expect.poll(lockWaiters, { timeout: 10_000 }).toBeGreaterThanOrEqual(1);
      await suspender.query("COMMIT");

      expect(await settled).toBe(SqlState.departmentManagerNotActive);
    } finally {
      await suspender.query("ROLLBACK").catch(() => undefined);
      suspender.release();
    }
    expect((await row("departments", department.id)).manager_member_id).toBeNull();
  });

  it("if that suspension is rolled back, the waiting appointment goes through", async () => {
    const { a } = await fixtures.twoTenants();
    const member = await fixtures.member(a.id);
    const department = await fixtures.department(a.id);
    const suspender = await pool.connect();
    try {
      await suspender.query("BEGIN");
      await setStatus(suspender, member.id, "SUSPENDED");
      const appoint = setManager(pool, department.id, member.id);
      await expect.poll(lockWaiters, { timeout: 10_000 }).toBeGreaterThanOrEqual(1);
      await suspender.query("ROLLBACK");
      await expect(appoint).resolves.toBeDefined();
    } finally {
      suspender.release();
    }
    expect((await row("departments", department.id)).manager_member_id).toBe(member.id);
  });

  it("under REPEATABLE READ the same race never leaves an inactive manager", async () => {
    for (let round = 0; round < 4; round++) {
      const { a } = await fixtures.twoTenants();
      const member = await fixtures.member(a.id);
      const department = await fixtures.department(a.id);
      const run = async (statement: string, params: unknown[]) => {
        const client = await pool.connect();
        try {
          await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
          await client.query(statement, params);
          await client.query("COMMIT");
          return "committed";
        } catch (error) {
          await client.query("ROLLBACK").catch(() => undefined);
          return (error as pg.DatabaseError).code ?? "unknown";
        } finally {
          client.release();
        }
      };

      const results = await Promise.all([
        run(`UPDATE departments SET manager_member_id = $2 WHERE id = $1`, [department.id, member.id]),
        run(`UPDATE organization_members SET status = 'SUSPENDED' WHERE id = $1`, [member.id]),
      ]);

      for (const result of results) expect(["committed", SqlState.departmentManagerNotActive, "40001"], `round ${round}: ${results}`).toContain(result);
      const manager = (await row("departments", department.id)).manager_member_id;
      if (manager) expect((await row("organization_members", manager)).status, `round ${round}: ${results}`).toBe("ACTIVE");
    }
  });
});

describe("an archived department", () => {
  it("has no manager", async () => {
    const { a } = await fixtures.twoTenants();
    const managed = await fixtures.department(a.id, { managerMemberId: a.owner.id });
    const archived = await fixtures.department(a.id, { archived: true });

    await expectRejected(archive(pool, managed.id), check("departments_archived_without_manager_check"));
    await expectRejected(setManager(pool, archived.id, a.owner.id), check("departments_archived_without_manager_check"));
    await expectRejected(fixtures.department(a.id, { archived: true, managerMemberId: a.owner.id }), check("departments_archived_without_manager_check"));
    // Clearing the manager and archiving in one statement is allowed.
    await expect(pool.query(`UPDATE departments SET archived_at = now(), manager_member_id = NULL WHERE id = $1`, [managed.id])).resolves.toBeDefined();
  });

  it("cannot be archived while anyone is assigned to it, whatever their status", async () => {
    const { a } = await fixtures.twoTenants();
    for (const status of ["ACTIVE", "SUSPENDED"]) {
      const department = await fixtures.department(a.id);
      const member = await fixtures.member(a.id);
      await assign(pool, member.id, department.id);
      await setStatus(pool, member.id, status);

      await expectRejected(archive(pool, department.id), ARCHIVED_IN_USE);
      expect((await row("departments", department.id)).archived_at, status).toBeNull();
    }
  });

  it("accepts no new member, by update or by insert", async () => {
    const { a } = await fixtures.twoTenants();
    const archived = await fixtures.department(a.id, { archived: true });
    const member = await fixtures.member(a.id);

    await expectRejected(assign(pool, member.id, archived.id), ARCHIVED_IN_USE);
    const user = await fixtures.user();
    await expectRejected(
      pool.query(
        `INSERT INTO organization_members (id, organization_id, user_id, role, department_id, updated_at) VALUES ($1, $2, $3, 'EMPLOYEE', $4, now())`,
        [randomUUID(), a.id, user.id, archived.id],
      ),
      ARCHIVED_IN_USE,
    );
    expect((await row("organization_members", member.id)).department_id).toBeNull();
  });

  it("can be emptied and archived in one transaction, in either order; half of it is refused", async () => {
    const { a } = await fixtures.twoTenants();
    for (const archiveFirst of [true, false]) {
      const [department, target] = await Promise.all([fixtures.department(a.id), fixtures.department(a.id)]);
      const member = await fixtures.member(a.id);
      await assign(pool, member.id, department.id);

      await fixtures.transaction(async (client) => {
        if (archiveFirst) await archive(client, department.id);
        await assign(client, member.id, target.id);
        if (!archiveFirst) await archive(client, department.id);
      });
      expect((await row("departments", department.id)).archived_at).not.toBeNull();
      expect((await row("organization_members", member.id)).department_id).toBe(target.id);
    }

    const department = await fixtures.department(a.id);
    const [one, two] = await Promise.all([fixtures.member(a.id), fixtures.member(a.id)]);
    await assign(pool, one.id, department.id);
    await assign(pool, two.id, department.id);
    await expectRejected(
      fixtures.transaction(async (client) => {
        await assign(client, one.id, null);
        await archive(client, department.id);
      }),
      ARCHIVED_IN_USE,
    );
    expect((await row("organization_members", one.id)).department_id).toBe(department.id);
  });

  it("assigning someone while a transaction is archiving the department waits, then is refused", async () => {
    const { a } = await fixtures.twoTenants();
    const department = await fixtures.department(a.id);
    const member = await fixtures.member(a.id);
    const archiver = await pool.connect();
    try {
      await archiver.query("BEGIN");
      await archive(archiver, department.id);

      const assignment = assign(pool, member.id, department.id);
      const settled = assignment.then(() => "committed", (error: pg.DatabaseError) => error.code);
      await expect.poll(lockWaiters, { timeout: 10_000 }).toBeGreaterThanOrEqual(1);
      await archiver.query("COMMIT");

      expect(await settled).toBe(SqlState.archivedDepartmentInUse);
    } finally {
      await archiver.query("ROLLBACK").catch(() => undefined);
      archiver.release();
    }
    expect((await row("organization_members", member.id)).department_id).toBeNull();
  });

  it("archiving while a transaction is assigning someone: the later commit is refused", async () => {
    const { a } = await fixtures.twoTenants();
    const department = await fixtures.department(a.id);
    const member = await fixtures.member(a.id);
    const assigner = await pool.connect();
    try {
      await assigner.query("BEGIN");
      await assign(assigner, member.id, department.id);
      // Committed meanwhile: nobody is assigned as far as anyone else can see.
      await archive(pool, department.id);

      await expectRejected(assigner.query("COMMIT"), ARCHIVED_IN_USE);
    } finally {
      await assigner.query("ROLLBACK").catch(() => undefined);
      assigner.release();
    }
    expect((await row("organization_members", member.id)).department_id).toBeNull();
    expect((await row("departments", department.id)).archived_at).not.toBeNull();
  });

  it("can be restored, and then takes members and a manager again", async () => {
    const { a } = await fixtures.twoTenants();
    const department = await fixtures.department(a.id, { archived: true });
    const member = await fixtures.member(a.id);

    await archive(pool, department.id, false);
    await expect(assign(pool, member.id, department.id)).resolves.toBeDefined();
    await expect(setManager(pool, department.id, member.id)).resolves.toBeDefined();
  });
});

describe("after every test in this file", () => {
  it("no department has an inactive manager, and no archived department has anyone assigned or a manager", async () => {
    const { rows } = await pool.query(
      `SELECT d.id FROM departments d
        WHERE (d.manager_member_id IS NOT NULL AND NOT EXISTS (
                 SELECT 1 FROM organization_members m
                  WHERE m.organization_id = d.organization_id AND m.id = d.manager_member_id AND m.status = 'ACTIVE'))
           OR (d.archived_at IS NOT NULL AND (d.manager_member_id IS NOT NULL OR EXISTS (
                 SELECT 1 FROM organization_members m WHERE m.department_id = d.id)))`,
    );
    expect(rows).toEqual([]);
  });

  it("the earlier invariants still hold: owners, project leads", async () => {
    const owners = await pool.query(
      `SELECT o.id FROM organizations o WHERE o.deleted_at IS NULL AND NOT EXISTS (
         SELECT 1 FROM organization_members m WHERE m.organization_id = o.id AND m.role = 'OWNER' AND m.status = 'ACTIVE')`,
    );
    const leads = await pool.query(
      `SELECT p.id FROM projects p WHERE NOT EXISTS (
         SELECT 1 FROM project_members pm JOIN organization_members m ON m.id = pm.member_id AND m.status = 'ACTIVE'
          WHERE pm.project_id = p.id AND pm.member_id = p.lead_member_id)`,
    );
    expect([owners.rows, leads.rows]).toEqual([[], []]);
  });
});
