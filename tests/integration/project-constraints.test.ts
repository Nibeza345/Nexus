import { randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createTestPool, expectRejected, Fixtures, SqlState } from "./support/database";

/**
 * What the database itself guarantees about projects and tasks, whoever
 * writes to it. Raw SQL on purpose: no service, no Prisma.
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

describe("a project cannot reach into another organization", () => {
  it("its lead and its creator must be members of its own organization", async () => {
    const { a, b } = await fixtures.twoTenants();

    await expectRejected(
      fixtures.insertProject({ organizationId: a.id, leadMemberId: b.owner.id, createdByMemberId: a.owner.id }),
      fk("projects_organization_id_lead_member_id_fkey"),
    );
    await expectRejected(
      fixtures.insertProject({ organizationId: a.id, leadMemberId: a.owner.id, createdByMemberId: b.owner.id }),
      fk("projects_organization_id_created_by_member_id_fkey"),
    );
  });

  it("an existing project's lead cannot be changed to someone from another organization", async () => {
    const { a, b } = await fixtures.twoTenants();
    const project = await fixtures.project(a);

    await expectRejected(
      pool.query(`UPDATE projects SET lead_member_id = $1 WHERE id = $2`, [b.owner.id, project.id]),
      fk("projects_organization_id_lead_member_id_fkey"),
    );
  });

  it("a project member must belong to the project's organization, and the project to it", async () => {
    const { a, b } = await fixtures.twoTenants();
    const [projectA, projectB] = await Promise.all([fixtures.project(a), fixtures.project(b)]);

    // A member of B on a project of A.
    await expectRejected(
      fixtures.insertProjectMember({ organizationId: a.id, projectId: projectA.id, memberId: b.owner.id, addedByMemberId: a.owner.id }),
      fk("project_members_organization_id_member_id_fkey"),
    );
    // A row claiming organization A for a project of B.
    await expectRejected(
      fixtures.insertProjectMember({ organizationId: a.id, projectId: projectB.id, memberId: a.owner.id }),
      fk("project_members_organization_id_project_id_fkey"),
    );
    // Added "by" someone from elsewhere.
    const colleague = await fixtures.member(a.id);
    await expectRejected(
      fixtures.insertProjectMember({ organizationId: a.id, projectId: projectA.id, memberId: colleague.id, addedByMemberId: b.owner.id }),
      fk("project_members_organization_id_added_by_member_id_fkey"),
    );
  });

  it("the same person cannot be on a project twice", async () => {
    const { a } = await fixtures.twoTenants();
    const project = await fixtures.project(a);

    await expectRejected(
      fixtures.insertProjectMember({ organizationId: a.id, projectId: project.id, memberId: a.owner.id }),
      { code: SqlState.uniqueViolation, constraint: "project_members_organization_id_project_id_member_id_key" },
    );
  });
});

describe("a task cannot reach into another organization or another project", () => {
  it("its project and its creator must be in its own organization", async () => {
    const { a, b } = await fixtures.twoTenants();
    const [projectA, projectB] = await Promise.all([fixtures.project(a), fixtures.project(b)]);

    await expectRejected(
      fixtures.insertTask({ organizationId: a.id, projectId: projectB.id, createdByMemberId: a.owner.id }),
      fk("tasks_organization_id_project_id_fkey"),
    );
    await expectRejected(
      fixtures.insertTask({ organizationId: a.id, projectId: projectA.id, createdByMemberId: b.owner.id }),
      fk("tasks_organization_id_created_by_member_id_fkey"),
    );
  });

  it("its assignee must be on its project: not merely in the organization, not on another project", async () => {
    const { a, b } = await fixtures.twoTenants();
    const [project, otherProject] = await Promise.all([fixtures.project(a), fixtures.project(a)]);
    const colleague = await fixtures.member(a.id);
    const elsewhere = await fixtures.member(a.id);
    await fixtures.insertProjectMember({ organizationId: a.id, projectId: otherProject.id, memberId: elsewhere.id });
    const assigneeFk = fk("tasks_organization_id_project_id_assignee_member_id_fkey");
    const task = (assigneeMemberId: string) =>
      fixtures.insertTask({ organizationId: a.id, projectId: project.id, createdByMemberId: a.owner.id, assigneeMemberId });

    await expectRejected(task(colleague.id), assigneeFk); // in the organization, on no project
    await expectRejected(task(elsewhere.id), assigneeFk); // on a different project
    await expectRejected(task(b.owner.id), assigneeFk); // another organization
    await expectRejected(task(randomUUID()), assigneeFk); // nobody
    await expect(task(a.owner.id)).resolves.toBeDefined(); // on the project
    await expect(
      fixtures.insertTask({ organizationId: a.id, projectId: project.id, createdByMemberId: a.owner.id }),
    ).resolves.toBeDefined(); // unassigned
  });

  it("an existing task cannot be reassigned to someone off the project, or moved away from its assignee's project", async () => {
    const { a } = await fixtures.twoTenants();
    const [project, otherProject] = await Promise.all([fixtures.project(a), fixtures.project(a)]);
    const outsider = await fixtures.member(a.id);
    const teammate = await fixtures.member(a.id);
    await fixtures.insertProjectMember({ organizationId: a.id, projectId: project.id, memberId: teammate.id });
    const task = await fixtures.insertTask({
      organizationId: a.id,
      projectId: project.id,
      createdByMemberId: a.owner.id,
      assigneeMemberId: teammate.id,
    });
    const assigneeFk = fk("tasks_organization_id_project_id_assignee_member_id_fkey");

    await expectRejected(pool.query(`UPDATE tasks SET assignee_member_id = $1 WHERE id = $2`, [outsider.id, task.id]), assigneeFk);
    // The teammate is not on the other project, so the task cannot go there with them.
    await expectRejected(pool.query(`UPDATE tasks SET project_id = $1 WHERE id = $2`, [otherProject.id, task.id]), assigneeFk);
  });
});

describe("nothing is orphaned by a delete", () => {
  it("a project member with tasks assigned on the project cannot be removed until they are unassigned", async () => {
    const { a } = await fixtures.twoTenants();
    const project = await fixtures.project(a);
    const teammate = await fixtures.member(a.id);
    const membership = await fixtures.insertProjectMember({ organizationId: a.id, projectId: project.id, memberId: teammate.id });
    const task = await fixtures.insertTask({
      organizationId: a.id,
      projectId: project.id,
      createdByMemberId: a.owner.id,
      assigneeMemberId: teammate.id,
    });

    await expectRejected(
      pool.query(`DELETE FROM project_members WHERE id = $1`, [membership.id]),
      fk("tasks_organization_id_project_id_assignee_member_id_fkey"),
    );
    await pool.query(`UPDATE tasks SET assignee_member_id = NULL WHERE id = $1`, [task.id]);
    await expect(pool.query(`DELETE FROM project_members WHERE id = $1`, [membership.id])).resolves.toBeDefined();
    // The task is still there, unassigned.
    const { rows } = await pool.query(`SELECT assignee_member_id FROM tasks WHERE id = $1`, [task.id]);
    expect(rows).toEqual([{ assignee_member_id: null }]);
  });

  it("a project with members or tasks cannot be deleted, and nothing cascades", async () => {
    const { a } = await fixtures.twoTenants();
    const project = await fixtures.project(a);
    const task = await fixtures.insertTask({ organizationId: a.id, projectId: project.id, createdByMemberId: a.owner.id });

    await expectRejected(pool.query(`DELETE FROM projects WHERE id = $1`, [project.id]), { code: SqlState.foreignKeyViolation });
    const remaining = await pool.query(`SELECT 1 FROM tasks WHERE id = $1`, [task.id]);
    expect(remaining.rowCount).toBe(1);
  });

  it("an organization member who leads a project, is on one, or created a task cannot be deleted", async () => {
    const { a } = await fixtures.twoTenants();
    const [lead, teammate, author] = await Promise.all([
      fixtures.member(a.id, "MANAGER"),
      fixtures.member(a.id),
      fixtures.member(a.id, "MANAGER"),
    ]);
    const project = await fixtures.insertProject({ organizationId: a.id, leadMemberId: lead.id, createdByMemberId: a.owner.id });
    await fixtures.insertProjectMember({ organizationId: a.id, projectId: project.id, memberId: teammate.id, addedByMemberId: a.owner.id });
    await fixtures.insertTask({ organizationId: a.id, projectId: project.id, createdByMemberId: author.id });
    const remove = (id: string) => pool.query(`DELETE FROM organization_members WHERE id = $1`, [id]);

    await expectRejected(remove(lead.id), fk("projects_organization_id_lead_member_id_fkey"));
    await expectRejected(remove(teammate.id), fk("project_members_organization_id_member_id_fkey"));
    await expectRejected(remove(author.id), fk("tasks_organization_id_created_by_member_id_fkey"));
  });

  it("an organization with projects cannot be deleted", async () => {
    const { a } = await fixtures.twoTenants();
    await fixtures.project(a);
    await expectRejected(pool.query(`DELETE FROM organizations WHERE id = $1`, [a.id]), { code: SqlState.foreignKeyViolation });
  });
});

describe("value constraints", () => {
  it("a project needs a real name of at most 120 characters", async () => {
    const { a } = await fixtures.twoTenants();
    const insert = (name: string) => fixtures.insertProject({ organizationId: a.id, leadMemberId: a.owner.id, name });

    await expectRejected(insert(""), check("projects_name_check"));
    await expectRejected(insert("   "), check("projects_name_check"));
    await expectRejected(insert("x".repeat(121)), check("projects_name_check"));
    await expect(insert("x".repeat(120))).resolves.toBeDefined();
  });

  it("a project cannot be due before it starts", async () => {
    const { a } = await fixtures.twoTenants();
    const insert = (dueDate: string | null) =>
      fixtures.insertProject({ organizationId: a.id, leadMemberId: a.owner.id, startDate: "2026-12-10", dueDate });

    await expectRejected(insert("2026-12-09"), check("projects_dates_check"));
    await expect(insert("2026-12-10")).resolves.toBeDefined();
    await expect(insert(null)).resolves.toBeDefined();
  });

  it("a task needs a real title of at most 200 characters", async () => {
    const { a } = await fixtures.twoTenants();
    const project = await fixtures.project(a);
    const insert = (title: string) =>
      fixtures.insertTask({ organizationId: a.id, projectId: project.id, createdByMemberId: a.owner.id, title });

    await expectRejected(insert(" "), check("tasks_title_check"));
    await expectRejected(insert("x".repeat(201)), check("tasks_title_check"));
    await expect(insert("x".repeat(200))).resolves.toBeDefined();
  });

  it("completed_at is set exactly when a task is done", async () => {
    const { a } = await fixtures.twoTenants();
    const project = await fixtures.project(a);
    const insert = (status: string, completedAt: string | null) =>
      fixtures.insertTask({ organizationId: a.id, projectId: project.id, createdByMemberId: a.owner.id, status, completedAt });
    const now = new Date().toISOString();

    await expectRejected(insert("DONE", null), check("tasks_completed_at_check"));
    await expectRejected(insert("TODO", now), check("tasks_completed_at_check"));
    await expectRejected(insert("CANCELLED", now), check("tasks_completed_at_check"));
    await expect(insert("DONE", now)).resolves.toBeDefined();
    await expect(insert("IN_PROGRESS", null)).resolves.toBeDefined();
  });

  it("unknown statuses and priorities are not accepted", async () => {
    const { a } = await fixtures.twoTenants();
    const project = await fixtures.project(a);

    await expect(pool.query(`UPDATE projects SET status = 'ARCHIVED' WHERE id = $1`, [project.id])).rejects.toThrow(/project_status/);
    await expect(
      fixtures.insertTask({ organizationId: a.id, projectId: project.id, createdByMemberId: a.owner.id, status: "BLOCKED" }),
    ).rejects.toThrow(/task_status/);
  });
});

/**
 * The project lead invariant (migration project_lead_invariant), tested with
 * direct SQL: for every project at COMMIT, the lead is one of the project's
 * own members and an ACTIVE member of the organization.
 */
describe("a project's lead is on the project", () => {
  const LEAD_FK = "projects_organization_id_id_lead_member_id_fkey";
  const leadFk = fk(LEAD_FK);
  const exists = async (table: string, id: string) =>
    (await pool.query(`SELECT 1 FROM ${table} WHERE id = $1`, [id])).rowCount === 1;
  const leadOf = async (projectId: string) =>
    (await pool.query<{ lead_member_id: string }>(`SELECT lead_member_id FROM projects WHERE id = $1`, [projectId])).rows[0]!.lead_member_id;

  it("the constraint is a deferred foreign key", async () => {
    const { rows } = await pool.query(
      `SELECT condeferrable, condeferred, confrelid::regclass::text AS target
         FROM pg_constraint WHERE conname = $1 AND conrelid = 'projects'::regclass`,
      [LEAD_FK],
    );
    expect(rows).toEqual([{ condeferrable: true, condeferred: true, target: "project_members" }]);
  });

  it("a project cannot be created with a lead who is not on it", async () => {
    const { a } = await fixtures.twoTenants();
    const before = (await pool.query(`SELECT count(*)::int AS n FROM projects WHERE organization_id = $1`, [a.id])).rows[0].n;

    // Alone in its transaction, and together with a membership for somebody else.
    await expectRejected(
      fixtures.insertProject({ organizationId: a.id, leadMemberId: a.owner.id, withoutLeadMembership: true }),
      leadFk,
    );
    const colleague = await fixtures.member(a.id);
    await expectRejected(
      fixtures.transaction(async (client) => {
        const id = randomUUID();
        await client.query(
          `INSERT INTO projects (id, organization_id, name, start_date, lead_member_id, created_by_member_id, updated_at)
           VALUES ($1, $2, 'No lead on it', '2026-12-01', $3, $3, now())`,
          [id, a.id, a.owner.id],
        );
        await client.query(
          `INSERT INTO project_members (id, organization_id, project_id, member_id, added_by_member_id) VALUES ($1, $2, $3, $4, $4)`,
          [randomUUID(), a.id, id, colleague.id],
        );
      }),
      leadFk,
    );

    const after = (await pool.query(`SELECT count(*)::int AS n FROM projects WHERE organization_id = $1`, [a.id])).rows[0].n;
    expect(after).toBe(before);
  });

  it("a project and its lead's membership can be created in one transaction, in either order of checking", async () => {
    const { a } = await fixtures.twoTenants();
    const project = await fixtures.insertProject({ organizationId: a.id, leadMemberId: a.owner.id });
    expect(await exists("projects", project.id)).toBe(true);
  });

  it("the current lead cannot be taken off the project", async () => {
    const { a } = await fixtures.twoTenants();
    const project = await fixtures.project(a);
    const remove = () =>
      pool.query(`DELETE FROM project_members WHERE project_id = $1 AND member_id = $2`, [project.id, a.owner.id]);

    await expectRejected(remove(), leadFk);
    // Nor inside a transaction that does other, valid things.
    const colleague = await fixtures.member(a.id);
    await expectRejected(
      fixtures.transaction(async (client) => {
        await client.query(
          `INSERT INTO project_members (id, organization_id, project_id, member_id, added_by_member_id) VALUES ($1, $2, $3, $4, $4)`,
          [randomUUID(), a.id, project.id, colleague.id],
        );
        await client.query(`DELETE FROM project_members WHERE project_id = $1 AND member_id = $2`, [project.id, a.owner.id]);
      }),
      leadFk,
    );

    const { rows } = await pool.query(`SELECT member_id FROM project_members WHERE project_id = $1`, [project.id]);
    expect(rows).toEqual([{ member_id: a.owner.id }]);
  });

  it("the lead cannot be changed to someone from another organization, or to someone not on the project", async () => {
    const { a, b } = await fixtures.twoTenants();
    const project = await fixtures.project(a);
    const [colleague, otherProjectMember] = await Promise.all([fixtures.member(a.id, "MANAGER"), fixtures.member(a.id, "MANAGER")]);
    const otherProject = await fixtures.project(a);
    await fixtures.insertProjectMember({ organizationId: a.id, projectId: otherProject.id, memberId: otherProjectMember.id });
    const setLead = (memberId: string) => pool.query(`UPDATE projects SET lead_member_id = $1 WHERE id = $2`, [memberId, project.id]);

    // Another organization: refused at once by the member foreign key.
    await expectRejected(setLead(b.owner.id), fk("projects_organization_id_lead_member_id_fkey"));
    // Same organization, on no project; and on a different project.
    await expectRejected(setLead(colleague.id), leadFk);
    await expectRejected(setLead(otherProjectMember.id), leadFk);
    // A membership row of another organization cannot be made to match either.
    await expectRejected(
      fixtures.insertProjectMember({ organizationId: b.id, projectId: project.id, memberId: b.owner.id }),
      fk("project_members_organization_id_project_id_fkey"),
    );

    expect(await leadOf(project.id)).toBe(a.owner.id);
  });

  it("a lead can be replaced, and the old lead taken off the project, in one transaction", async () => {
    const { a } = await fixtures.twoTenants();
    const successor = await fixtures.member(a.id, "MANAGER");
    const addSuccessor = `INSERT INTO project_members (id, organization_id, project_id, member_id, added_by_member_id) VALUES ($1, $2, $3, $4, $4)`;
    const removeOldLead = `DELETE FROM project_members WHERE project_id = $1 AND member_id = $2`;
    const setLead = `UPDATE projects SET lead_member_id = $1 WHERE id = $2`;

    // Every order of the three statements is valid, because the check waits for COMMIT.
    const orders: ("add" | "lead" | "remove")[][] = [
      ["add", "lead", "remove"],
      ["remove", "lead", "add"],
      ["lead", "remove", "add"],
    ];
    for (const order of orders) {
      const project = await fixtures.project(a);
      await fixtures.transaction(async (client) => {
        for (const step of order) {
          if (step === "add") await client.query(addSuccessor, [randomUUID(), a.id, project.id, successor.id]);
          if (step === "lead") await client.query(setLead, [successor.id, project.id]);
          if (step === "remove") await client.query(removeOldLead, [project.id, a.owner.id]);
        }
      });
      expect(await leadOf(project.id), order.join(" > ")).toBe(successor.id);
      const { rows } = await pool.query(`SELECT member_id FROM project_members WHERE project_id = $1`, [project.id]);
      expect(rows).toEqual([{ member_id: successor.id }]);
    }
  });

  it("half of that change is refused at COMMIT and leaves nothing behind", async () => {
    const { a } = await fixtures.twoTenants();
    const project = await fixtures.project(a);
    const successor = await fixtures.member(a.id, "MANAGER");

    // The new lead is named but never added to the project.
    await expectRejected(
      fixtures.transaction(async (client) => {
        await client.query(`UPDATE projects SET lead_member_id = $1 WHERE id = $2`, [successor.id, project.id]);
        await client.query(`DELETE FROM project_members WHERE project_id = $1 AND member_id = $2`, [project.id, a.owner.id]);
      }),
      leadFk,
    );

    expect(await leadOf(project.id)).toBe(a.owner.id);
    const { rows } = await pool.query(`SELECT member_id FROM project_members WHERE project_id = $1`, [project.id]);
    expect(rows).toEqual([{ member_id: a.owner.id }]);
  });

  it("removing someone from a project races with making them its lead: never both", async () => {
    for (let round = 0; round < 5; round++) {
      const { a } = await fixtures.twoTenants();
      const project = await fixtures.project(a);
      const candidate = await fixtures.member(a.id, "MANAGER");
      await fixtures.insertProjectMember({ organizationId: a.id, projectId: project.id, memberId: candidate.id });

      const results = await Promise.allSettled([
        pool.query(`DELETE FROM project_members WHERE project_id = $1 AND member_id = $2`, [project.id, candidate.id]),
        pool.query(`UPDATE projects SET lead_member_id = $1 WHERE id = $2`, [candidate.id, project.id]),
      ]);

      // Exactly one of them wins, and the state is consistent with the winner.
      expect(results.filter((result) => result.status === "fulfilled"), `round ${round}`).toHaveLength(1);
      const lead = await leadOf(project.id);
      const onProject = (await pool.query(`SELECT member_id FROM project_members WHERE project_id = $1`, [project.id])).rows.map((row) => row.member_id);
      expect(onProject).toContain(lead);
    }
  });

  it("the removal is held back while a transaction that makes the member lead is open", async () => {
    const { a } = await fixtures.twoTenants();
    const project = await fixtures.project(a);
    const candidate = await fixtures.member(a.id, "MANAGER");
    await fixtures.insertProjectMember({ organizationId: a.id, projectId: project.id, memberId: candidate.id });
    const holder = await pool.connect();
    try {
      await holder.query("BEGIN");
      // Removing the candidate is in progress, not yet committed.
      await holder.query(`DELETE FROM project_members WHERE project_id = $1 AND member_id = $2`, [project.id, candidate.id]);

      // Making them lead must wait for that outcome, then fail: the row is gone.
      const promote = pool.query(`UPDATE projects SET lead_member_id = $1 WHERE id = $2`, [candidate.id, project.id]);
      const settled = promote.then(() => "committed", (error: pg.DatabaseError) => error.constraint ?? error.code);
      await expect
        .poll(async () => (await pool.query(`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`)).rows[0].n, { timeout: 10_000 })
        .toBeGreaterThanOrEqual(1);
      await holder.query("COMMIT");

      expect(await settled).toBe(LEAD_FK);
    } finally {
      await holder.query("ROLLBACK").catch(() => undefined);
      holder.release();
    }
    expect(await leadOf(project.id)).toBe(a.owner.id);
  });
});

describe("a project's lead is an active member", () => {
  const NOT_ACTIVE = { code: SqlState.projectLeadNotActive };
  const setStatus = (client: pg.Pool | pg.PoolClient, memberId: string, status: string) =>
    client.query(`UPDATE organization_members SET status = $2::member_status WHERE id = $1`, [memberId, status]);
  const statusOf = async (memberId: string) =>
    (await pool.query(`SELECT status FROM organization_members WHERE id = $1`, [memberId])).rows[0].status;
  const leadOf = async (projectId: string) =>
    (await pool.query(`SELECT lead_member_id FROM projects WHERE id = $1`, [projectId])).rows[0].lead_member_id;
  const lockWaiters = async () =>
    (await pool.query(`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`)).rows[0].n;

  it.each(["SUSPENDED", "REMOVED"])("a project cannot be created with a %s lead", async (status) => {
    const { a } = await fixtures.twoTenants();
    const member = await fixtures.member(a.id, "MANAGER");
    await setStatus(pool, member.id, status);

    await expectRejected(fixtures.insertProject({ organizationId: a.id, leadMemberId: member.id, createdByMemberId: a.owner.id }), NOT_ACTIVE);
  });

  it.each(["SUSPENDED", "REMOVED"])("an existing project's lead cannot be changed to a %s member", async (status) => {
    const { a } = await fixtures.twoTenants();
    const project = await fixtures.project(a);
    const member = await fixtures.member(a.id, "MANAGER");
    await fixtures.insertProjectMember({ organizationId: a.id, projectId: project.id, memberId: member.id });
    await setStatus(pool, member.id, status);

    await expectRejected(pool.query(`UPDATE projects SET lead_member_id = $1 WHERE id = $2`, [member.id, project.id]), NOT_ACTIVE);
    expect(await leadOf(project.id)).toBe(a.owner.id);
  });

  it.each(["SUSPENDED", "REMOVED"])("a member who leads a project cannot become %s", async (status) => {
    const { a } = await fixtures.twoTenants();
    const lead = await fixtures.member(a.id, "MANAGER");
    await fixtures.insertProject({ organizationId: a.id, leadMemberId: lead.id, createdByMemberId: a.owner.id });

    await expectRejected(setStatus(pool, lead.id, status), NOT_ACTIVE);
    expect(await statusOf(lead.id)).toBe("ACTIVE");
  });

  it("a member who leads nothing can be suspended, removed and reactivated freely", async () => {
    const { a } = await fixtures.twoTenants();
    const project = await fixtures.project(a);
    const member = await fixtures.member(a.id);
    await fixtures.insertProjectMember({ organizationId: a.id, projectId: project.id, memberId: member.id });

    for (const status of ["SUSPENDED", "ACTIVE", "REMOVED", "ACTIVE"]) {
      await setStatus(pool, member.id, status);
      expect(await statusOf(member.id)).toBe(status);
    }
  });

  it("a lead can be suspended if their projects are handed on in the same transaction, in either order", async () => {
    const { a } = await fixtures.twoTenants();
    for (const suspendFirst of [true, false]) {
      const lead = await fixtures.member(a.id, "MANAGER");
      const project = await fixtures.insertProject({ organizationId: a.id, leadMemberId: lead.id, createdByMemberId: a.owner.id });

      await fixtures.transaction(async (client) => {
        const handOver = async () => {
          await client.query(
            `INSERT INTO project_members (id, organization_id, project_id, member_id, added_by_member_id) VALUES ($1, $2, $3, $4, $4)`,
            [randomUUID(), a.id, project.id, a.owner.id],
          );
          await client.query(`UPDATE projects SET lead_member_id = $1 WHERE id = $2`, [a.owner.id, project.id]);
        };
        if (suspendFirst) await setStatus(client, lead.id, "SUSPENDED");
        await handOver();
        if (!suspendFirst) await setStatus(client, lead.id, "SUSPENDED");
      });

      expect(await statusOf(lead.id)).toBe("SUSPENDED");
      expect(await leadOf(project.id)).toBe(a.owner.id);
    }
  });

  it("suspending a member while a transaction is making them a lead: the later commit is refused", async () => {
    const { a } = await fixtures.twoTenants();
    const project = await fixtures.project(a);
    const member = await fixtures.member(a.id, "MANAGER");
    await fixtures.insertProjectMember({ organizationId: a.id, projectId: project.id, memberId: member.id });
    const promoter = await pool.connect();
    try {
      await promoter.query("BEGIN");
      await promoter.query(`UPDATE projects SET lead_member_id = $1 WHERE id = $2`, [member.id, project.id]);
      // Meanwhile, and committed at once: the member is suspended. It leads nothing that is committed.
      await setStatus(pool, member.id, "SUSPENDED");

      // The promotion now commits against a suspended member, and is refused.
      await expectRejected(promoter.query("COMMIT"), NOT_ACTIVE);
    } finally {
      await promoter.query("ROLLBACK").catch(() => undefined);
      promoter.release();
    }
    expect(await leadOf(project.id)).toBe(a.owner.id);
    expect(await statusOf(member.id)).toBe("SUSPENDED");
  });

  it("making a member lead while a transaction is suspending them waits for it, then is refused", async () => {
    const { a } = await fixtures.twoTenants();
    const project = await fixtures.project(a);
    const member = await fixtures.member(a.id, "MANAGER");
    await fixtures.insertProjectMember({ organizationId: a.id, projectId: project.id, memberId: member.id });
    const suspender = await pool.connect();
    try {
      await suspender.query("BEGIN");
      await setStatus(suspender, member.id, "SUSPENDED");

      // Its commit-time check needs the member row, which the suspension holds.
      const promote = pool.query(`UPDATE projects SET lead_member_id = $1 WHERE id = $2`, [member.id, project.id]);
      const settled = promote.then(() => "committed", (error: pg.DatabaseError) => error.code);
      await expect.poll(lockWaiters, { timeout: 10_000 }).toBeGreaterThanOrEqual(1);
      await suspender.query("COMMIT");

      expect(await settled).toBe(SqlState.projectLeadNotActive);
    } finally {
      await suspender.query("ROLLBACK").catch(() => undefined);
      suspender.release();
    }
    expect(await leadOf(project.id)).toBe(a.owner.id);
  });

  it("if the suspension is rolled back instead, the waiting promotion goes through", async () => {
    const { a } = await fixtures.twoTenants();
    const project = await fixtures.project(a);
    const member = await fixtures.member(a.id, "MANAGER");
    await fixtures.insertProjectMember({ organizationId: a.id, projectId: project.id, memberId: member.id });
    const suspender = await pool.connect();
    try {
      await suspender.query("BEGIN");
      await setStatus(suspender, member.id, "SUSPENDED");
      const promote = pool.query(`UPDATE projects SET lead_member_id = $1 WHERE id = $2`, [member.id, project.id]);
      await expect.poll(lockWaiters, { timeout: 10_000 }).toBeGreaterThanOrEqual(1);
      await suspender.query("ROLLBACK");

      await expect(promote).resolves.toBeDefined();
    } finally {
      suspender.release();
    }
    expect(await leadOf(project.id)).toBe(member.id);
    expect(await statusOf(member.id)).toBe("ACTIVE");
  });

  it("under REPEATABLE READ the same race ends in a refusal or a serialization failure, never an inactive lead", async () => {
    for (let round = 0; round < 4; round++) {
      const { a } = await fixtures.twoTenants();
      const project = await fixtures.project(a);
      const member = await fixtures.member(a.id, "MANAGER");
      await fixtures.insertProjectMember({ organizationId: a.id, projectId: project.id, memberId: member.id });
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
        run(`UPDATE projects SET lead_member_id = $1 WHERE id = $2`, [member.id, project.id]),
        run(`UPDATE organization_members SET status = 'SUSPENDED' WHERE id = $1`, [member.id]),
      ]);

      for (const result of results) expect(["committed", SqlState.projectLeadNotActive, "40001"], `round ${round}: ${results}`).toContain(result);
      const lead = await leadOf(project.id);
      expect(await statusOf(lead), `round ${round}: ${results}`).toBe("ACTIVE");
    }
  });

  it("after every test in this file, no project has a lead who is off the project or not active", async () => {
    const { rows } = await pool.query(
      `SELECT p.id FROM projects p
        WHERE NOT EXISTS (SELECT 1 FROM project_members pm
                           WHERE pm.organization_id = p.organization_id AND pm.project_id = p.id AND pm.member_id = p.lead_member_id)
           OR NOT EXISTS (SELECT 1 FROM organization_members m
                           WHERE m.organization_id = p.organization_id AND m.id = p.lead_member_id AND m.status = 'ACTIVE')`,
    );
    expect(rows).toEqual([]);
  });
});