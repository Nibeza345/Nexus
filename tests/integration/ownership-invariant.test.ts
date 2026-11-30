import { randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { db } from "@/server/db/client";
import { getSqlState } from "@/server/db/errors";
import { leaveOrganization, transferOwnership } from "@/server/organizations/members";
import { deleteOrganization } from "@/server/organizations/organizations";

import { createTestPool, expectRejected, Fixtures, SqlState } from "./support/database";
import { addMember, contextFor, createOrg, createUser, expectDomainError } from "./support/tenancy";

/**
 * The ownership invariant, enforced by PostgreSQL itself:
 *
 *   every organization that is not soft-deleted has at least one member with
 *   role OWNER and status ACTIVE when a transaction commits.
 *
 * These tests use raw SQL on their own connections, so nothing in the
 * application can be what makes them pass.
 */

let pool: pg.Pool;
let fixtures: Fixtures;

beforeAll(() => {
  // Enough connections for the concurrency tests to hold several open.
  pool = createTestPool();
  pool.options.max = 12;
  fixtures = new Fixtures(pool);
});

afterAll(async () => {
  await pool.end();
  await db().$disconnect();
});

const NO_OWNER = { code: SqlState.organizationWithoutOwner, message: /must have at least one active owner/ };

const activeOwners = async (organizationId: string) =>
  (
    await pool.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM organization_members
        WHERE organization_id = $1 AND role = 'OWNER' AND status = 'ACTIVE'`,
      [organizationId],
    )
  ).rows[0]!.n;

/** Runs statements in one transaction on a dedicated connection. */
async function transaction<T>(
  work: (client: pg.PoolClient) => Promise<T>,
  isolation: "READ COMMITTED" | "REPEATABLE READ" | "SERIALIZABLE" = "READ COMMITTED",
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query(`BEGIN ISOLATION LEVEL ${isolation}`);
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

const insertOrganization = (client: pg.PoolClient | pg.Pool, id: string) =>
  client.query(`INSERT INTO organizations (id, name, slug, updated_at) VALUES ($1, 'Org', $2, now())`, [
    id,
    `own-${randomUUID().replaceAll("-", "").slice(0, 12)}`,
  ]);

const insertMember = (
  client: pg.PoolClient | pg.Pool,
  organizationId: string,
  userId: string,
  role = "OWNER",
  status = "ACTIVE",
) =>
  client.query(
    `INSERT INTO organization_members (id, organization_id, user_id, role, status, updated_at)
     VALUES ($1, $2, $3, $4::org_role, $5::member_status, now()) RETURNING id`,
    [randomUUID(), organizationId, userId, role, status],
  );

const organizationExists = async (id: string) =>
  (await pool.query(`SELECT 1 FROM organizations WHERE id = $1`, [id])).rowCount === 1;

/** An organization with `count` active owners. */
async function organizationWithOwners(count: number) {
  const organization = await fixtures.organization();
  const owners = [organization.owner.id];
  for (let index = 1; index < count; index++) {
    owners.push((await fixtures.member(organization.id, "OWNER")).id);
  }
  return { id: organization.id, owners };
}

describe("creating an organization", () => {
  it("commits when the organization and its active owner are created in one transaction", async () => {
    const user = await fixtures.user();
    const id = randomUUID();

    await transaction(async (client) => {
      // In this order the organization exists without an owner for a moment.
      // The check is deferred to commit, so that is allowed.
      await insertOrganization(client, id);
      await insertMember(client, id, user.id);
    });

    expect(await activeOwners(id)).toBe(1);
  });

  it("cannot be committed without any member", async () => {
    const id = randomUUID();

    await expectRejected(insertOrganization(pool, id), NO_OWNER);
    await expectRejected(
      transaction((client) => insertOrganization(client, id)),
      NO_OWNER,
    );

    expect(await organizationExists(id)).toBe(false);
  });

  it.each([
    ["an active admin", "ADMIN", "ACTIVE"],
    ["an active manager", "MANAGER", "ACTIVE"],
    ["an active employee", "EMPLOYEE", "ACTIVE"],
    ["a suspended owner", "OWNER", "SUSPENDED"],
    ["a removed owner", "OWNER", "REMOVED"],
  ])("cannot be committed with only %s", async (_label, role, status) => {
    const user = await fixtures.user();
    const id = randomUUID();

    await expectRejected(
      transaction(async (client) => {
        await insertOrganization(client, id);
        await insertMember(client, id, user.id, role, status);
      }),
      NO_OWNER,
    );

    expect(await organizationExists(id)).toBe(false);
  });

  it("the failure happens at COMMIT, and the whole transaction is undone", async () => {
    const user = await fixtures.user();
    const id = randomUUID();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await insertOrganization(client, id);
      await insertMember(client, id, user.id, "ADMIN");
      // Nothing has failed yet: every statement so far succeeded.
      await expectRejected(client.query("COMMIT"), NO_OWNER);
    } finally {
      client.release();
    }

    expect(await organizationExists(id)).toBe(false);
    const orphans = await pool.query(`SELECT 1 FROM organization_members WHERE organization_id = $1`, [id]);
    expect(orphans.rowCount).toBe(0);
  });
});

describe("the last active owner, by direct SQL", () => {
  it.each([
    ["demoted", `UPDATE organization_members SET role = 'ADMIN' WHERE id = $1`],
    ["demoted to employee", `UPDATE organization_members SET role = 'EMPLOYEE' WHERE id = $1`],
    ["suspended", `UPDATE organization_members SET status = 'SUSPENDED' WHERE id = $1`],
    ["removed", `UPDATE organization_members SET status = 'REMOVED', removed_at = now() WHERE id = $1`],
    ["deleted", `DELETE FROM organization_members WHERE id = $1`],
    ["demoted and suspended at once", `UPDATE organization_members SET role = 'ADMIN', status = 'SUSPENDED' WHERE id = $1`],
  ])("cannot be %s", async (_label, statement) => {
    const organization = await organizationWithOwners(1);
    // Other members exist; none of them is an owner.
    await fixtures.member(organization.id, "ADMIN");

    await expectRejected(pool.query(statement, [organization.owners[0]]), NO_OWNER);

    expect(await activeOwners(organization.id)).toBe(1);
  });

  it("cannot be bypassed by a bulk update", async () => {
    const organization = await organizationWithOwners(3);

    await expectRejected(
      pool.query(`UPDATE organization_members SET role = 'EMPLOYEE' WHERE organization_id = $1`, [organization.id]),
      NO_OWNER,
    );
    await expectRejected(
      pool.query(`UPDATE organization_members SET status = 'SUSPENDED' WHERE organization_id = $1 AND role = 'OWNER'`, [
        organization.id,
      ]),
      NO_OWNER,
    );

    expect(await activeOwners(organization.id)).toBe(3);
  });

  it("cannot be bypassed by making the check immediate", async () => {
    const organization = await organizationWithOwners(1);

    await expectRejected(
      transaction(async (client) => {
        // This only moves the check earlier; it cannot switch it off.
        await client.query("SET CONSTRAINTS ALL IMMEDIATE");
        await client.query(`UPDATE organization_members SET role = 'ADMIN' WHERE id = $1`, [organization.owners[0]]);
      }),
      NO_OWNER,
    );

    expect(await activeOwners(organization.id)).toBe(1);
  });

  it("with two owners, one can be demoted, and then the other is the last", async () => {
    const organization = await organizationWithOwners(2);

    await pool.query(`UPDATE organization_members SET role = 'ADMIN' WHERE id = $1`, [organization.owners[0]]);
    expect(await activeOwners(organization.id)).toBe(1);

    await expectRejected(
      pool.query(`UPDATE organization_members SET role = 'ADMIN' WHERE id = $1`, [organization.owners[1]]),
      NO_OWNER,
    );
  });

  it("changes to members who are not owners are unaffected", async () => {
    const organization = await organizationWithOwners(1);
    const admin = await fixtures.member(organization.id, "ADMIN");

    for (const statement of [
      `UPDATE organization_members SET role = 'MANAGER' WHERE id = $1`,
      `UPDATE organization_members SET status = 'SUSPENDED' WHERE id = $1`,
      `UPDATE organization_members SET status = 'ACTIVE' WHERE id = $1`,
      `UPDATE organization_members SET job_title = 'Lead' WHERE id = $1`,
      `DELETE FROM organization_members WHERE id = $1`,
    ]) {
      const result = await pool.query(statement, [admin.id]);
      expect(result.rowCount, statement).toBe(1);
    }
  });
});

describe("transferring ownership in one transaction", () => {
  it("demote the old owner, then promote the new one: allowed", async () => {
    const organization = await organizationWithOwners(1);
    const successor = await fixtures.member(organization.id, "ADMIN");

    await transaction(async (client) => {
      // Between these two statements the organization has no owner.
      await client.query(`UPDATE organization_members SET role = 'ADMIN' WHERE id = $1`, [organization.owners[0]]);
      await client.query(`UPDATE organization_members SET role = 'OWNER' WHERE id = $1`, [successor.id]);
    });

    expect(await activeOwners(organization.id)).toBe(1);
    const { rows } = await pool.query(`SELECT role FROM organization_members WHERE id = $1`, [successor.id]);
    expect(rows[0].role).toBe("OWNER");
  });

  it("promote first, then demote: allowed", async () => {
    const organization = await organizationWithOwners(1);
    const successor = await fixtures.member(organization.id, "EMPLOYEE");

    await transaction(async (client) => {
      await client.query(`UPDATE organization_members SET role = 'OWNER' WHERE id = $1`, [successor.id]);
      await client.query(`UPDATE organization_members SET role = 'ADMIN' WHERE id = $1`, [organization.owners[0]]);
    });

    expect(await activeOwners(organization.id)).toBe(1);
  });

  it("replacing the owner row entirely (delete, then insert another) in one transaction: allowed", async () => {
    const organization = await organizationWithOwners(1);
    const user = await fixtures.user();

    await transaction(async (client) => {
      await client.query(`DELETE FROM organization_members WHERE id = $1`, [organization.owners[0]]);
      await insertMember(client, organization.id, user.id);
    });

    expect(await activeOwners(organization.id)).toBe(1);
  });

  it("a transfer that never promotes anyone is rejected at commit", async () => {
    const organization = await organizationWithOwners(1);
    const successor = await fixtures.member(organization.id, "ADMIN");

    await expectRejected(
      transaction(async (client) => {
        await client.query(`UPDATE organization_members SET role = 'ADMIN' WHERE id = $1`, [organization.owners[0]]);
        await client.query(`UPDATE organization_members SET job_title = 'New boss' WHERE id = $1`, [successor.id]);
      }),
      NO_OWNER,
    );

    expect(await activeOwners(organization.id)).toBe(1);
  });

  it("a transfer to a suspended member is rejected at commit", async () => {
    const organization = await organizationWithOwners(1);
    const successor = await fixtures.member(organization.id, "ADMIN");
    await pool.query(`UPDATE organization_members SET status = 'SUSPENDED' WHERE id = $1`, [successor.id]);

    await expectRejected(
      transaction(async (client) => {
        await client.query(`UPDATE organization_members SET role = 'OWNER' WHERE id = $1`, [successor.id]);
        await client.query(`UPDATE organization_members SET role = 'ADMIN' WHERE id = $1`, [organization.owners[0]]);
      }),
      NO_OWNER,
    );
  });
});

describe("soft deletion and restoration", () => {
  it("soft-deleting an organization is allowed and does not disturb its owner", async () => {
    const organization = await organizationWithOwners(1);

    const result = await pool.query(`UPDATE organizations SET deleted_at = now() WHERE id = $1`, [organization.id]);

    expect(result.rowCount).toBe(1);
    expect(await activeOwners(organization.id)).toBe(1);
  });

  it("a soft-deleted organization is not held to the invariant", async () => {
    const organization = await organizationWithOwners(1);
    await pool.query(`UPDATE organizations SET deleted_at = now() WHERE id = $1`, [organization.id]);

    const result = await pool.query(`UPDATE organization_members SET role = 'ADMIN' WHERE id = $1`, [
      organization.owners[0],
    ]);

    expect(result.rowCount).toBe(1);
    expect(await activeOwners(organization.id)).toBe(0);
  });

  it("soft-deleting and removing the owner in the same transaction is allowed", async () => {
    const organization = await organizationWithOwners(1);

    await transaction(async (client) => {
      await client.query(`UPDATE organization_members SET status = 'REMOVED' WHERE id = $1`, [organization.owners[0]]);
      await client.query(`UPDATE organizations SET deleted_at = now() WHERE id = $1`, [organization.id]);
    });

    expect(await activeOwners(organization.id)).toBe(0);
  });

  it("cannot be restored without an active owner", async () => {
    const organization = await organizationWithOwners(1);
    await pool.query(`UPDATE organizations SET deleted_at = now() WHERE id = $1`, [organization.id]);
    await pool.query(`UPDATE organization_members SET status = 'SUSPENDED' WHERE id = $1`, [organization.owners[0]]);

    await expectRejected(
      pool.query(`UPDATE organizations SET deleted_at = NULL WHERE id = $1`, [organization.id]),
      NO_OWNER,
    );

    const { rows } = await pool.query(`SELECT deleted_at FROM organizations WHERE id = $1`, [organization.id]);
    expect(rows[0].deleted_at).not.toBeNull();
  });

  it("can be restored once it has an active owner, in the same transaction or before", async () => {
    const organization = await organizationWithOwners(1);
    await pool.query(`UPDATE organizations SET deleted_at = now() WHERE id = $1`, [organization.id]);
    await pool.query(`UPDATE organization_members SET role = 'ADMIN' WHERE id = $1`, [organization.owners[0]]);

    await transaction(async (client) => {
      await client.query(`UPDATE organizations SET deleted_at = NULL WHERE id = $1`, [organization.id]);
      await client.query(`UPDATE organization_members SET role = 'OWNER' WHERE id = $1`, [organization.owners[0]]);
    });

    expect(await activeOwners(organization.id)).toBe(1);
  });

  it("an organization and all its members can still be hard-deleted together", async () => {
    const organization = await organizationWithOwners(1);

    await transaction(async (client) => {
      await client.query(`DELETE FROM organization_members WHERE organization_id = $1`, [organization.id]);
      await client.query(`DELETE FROM organizations WHERE id = $1`, [organization.id]);
    });

    expect(await organizationExists(organization.id)).toBe(false);
  });

  it("deleting every member but leaving the organization is rejected", async () => {
    const organization = await organizationWithOwners(2);

    await expectRejected(
      pool.query(`DELETE FROM organization_members WHERE organization_id = $1`, [organization.id]),
      NO_OWNER,
    );

    expect(await activeOwners(organization.id)).toBe(2);
  });
});

describe("concurrent direct SQL cannot leave an organization ownerless", () => {
  const demote = (client: pg.PoolClient | pg.Pool, memberId: string) =>
    client.query(`UPDATE organization_members SET role = 'ADMIN' WHERE id = $1`, [memberId]);
  const settled = async (promise: Promise<unknown>, ms: number) =>
    Promise.race([promise.then(() => true, () => true), new Promise<false>((resolve) => setTimeout(() => resolve(false), ms))]);

  it("READ COMMITTED: the second transaction waits for the first, then fails its commit", async () => {
    const organization = await organizationWithOwners(2);
    const [first, second] = [await pool.connect(), await pool.connect()];
    try {
      await first.query("BEGIN");
      await second.query("BEGIN");
      await demote(first, organization.owners[0]!);

      // Each transaction removes a DIFFERENT owner. Neither can see the
      // other's uncommitted change, so a bare commit-time count would let
      // both through. The second must instead be made to wait.
      const secondDemotion = demote(second, organization.owners[1]!);
      expect(await settled(secondDemotion, 400), "second transaction should be blocked").toBe(false);

      await first.query("COMMIT");
      await secondDemotion; // unblocked by the first transaction's commit
      await expectRejected(second.query("COMMIT"), NO_OWNER);
    } finally {
      first.release();
      second.release();
    }

    expect(await activeOwners(organization.id)).toBe(1);
  });

  it.each(["REPEATABLE READ", "SERIALIZABLE"] as const)(
    "%s: the second transaction fails with a serialization error instead of deciding on stale data",
    async (isolation) => {
      const organization = await organizationWithOwners(2);
      const [first, second] = [await pool.connect(), await pool.connect()];
      try {
        await first.query(`BEGIN ISOLATION LEVEL ${isolation}`);
        await second.query(`BEGIN ISOLATION LEVEL ${isolation}`);
        // Fix the second transaction's snapshot before the first changes anything.
        await second.query(`SELECT count(*) FROM organization_members WHERE organization_id = $1`, [organization.id]);
        await demote(first, organization.owners[0]!);

        const secondDemotion = demote(second, organization.owners[1]!);
        expect(await settled(secondDemotion, 400)).toBe(false);
        await first.query("COMMIT");

        await expectRejected(secondDemotion, { code: "40001" });
        await second.query("ROLLBACK");
      } finally {
        first.release();
        second.release();
      }

      expect(await activeOwners(organization.id)).toBe(1);
    },
  );

  it("if the first transaction rolls back, the second goes through", async () => {
    const organization = await organizationWithOwners(2);
    const [first, second] = [await pool.connect(), await pool.connect()];
    try {
      await first.query("BEGIN");
      await second.query("BEGIN");
      await demote(first, organization.owners[0]!);
      const secondDemotion = demote(second, organization.owners[1]!);

      await first.query("ROLLBACK");
      await secondDemotion;
      await second.query("COMMIT");
    } finally {
      first.release();
      second.release();
    }

    expect(await activeOwners(organization.id)).toBe(1);
  });

  it("many simultaneous attempts to remove every owner always leave exactly one", async () => {
    const statements = [
      `UPDATE organization_members SET role = 'ADMIN' WHERE id = $1`,
      `UPDATE organization_members SET status = 'SUSPENDED' WHERE id = $1`,
      `UPDATE organization_members SET status = 'REMOVED' WHERE id = $1`,
      `DELETE FROM organization_members WHERE id = $1`,
    ];

    for (let round = 0; round < 10; round++) {
      const organization = await organizationWithOwners(4);

      // Every owner is attacked at the same instant, each a different way.
      const results = await Promise.allSettled(
        organization.owners.map((owner, index) => pool.query(statements[index % statements.length]!, [owner])),
      );

      const failures = results.filter((result) => result.status === "rejected") as PromiseRejectedResult[];
      expect(await activeOwners(organization.id), `round ${round}`).toBe(1);
      expect(failures, `round ${round}`).toHaveLength(1);
      // Refused by the invariant, or picked as the victim of a deadlock:
      // either way the transaction did not commit.
      expect(["NX003", "40P01"], `round ${round}`).toContain((failures[0]!.reason as pg.DatabaseError).code);
    }
  }, 60_000);

  it("a racing restore and owner removal cannot produce a live organization without an owner", async () => {
    for (let round = 0; round < 8; round++) {
      const organization = await organizationWithOwners(1);
      await pool.query(`UPDATE organizations SET deleted_at = now() WHERE id = $1`, [organization.id]);

      await Promise.allSettled([
        pool.query(`UPDATE organizations SET deleted_at = NULL WHERE id = $1`, [organization.id]),
        pool.query(`UPDATE organization_members SET role = 'ADMIN' WHERE id = $1`, [organization.owners[0]]),
      ]);

      const { rows } = await pool.query<{ live: boolean }>(
        `SELECT deleted_at IS NULL AS live FROM organizations WHERE id = $1`,
        [organization.id],
      );
      if (rows[0]!.live) expect(await activeOwners(organization.id), `round ${round}`).toBeGreaterThanOrEqual(1);
    }
  }, 60_000);

  it("PROOF the serialization matters: with only the deferred count, the same race leaves no owner", async () => {
    // Switch off the two triggers that make concurrent owner changes take
    // turns, leaving the deferred check in place, and replay the first test
    // of this block. This is the naive design the migration warns about.
    const serializers = ["organization_members_serialize_owner_update", "organization_members_serialize_owner_delete"];
    const organization = await organizationWithOwners(2);
    const [first, second] = [await pool.connect(), await pool.connect()];
    try {
      for (const name of serializers) await pool.query(`ALTER TABLE organization_members DISABLE TRIGGER "${name}"`);

      // REPEATABLE READ makes the flaw deterministic: a transaction keeps the
      // snapshot it started with, so its commit-time count cannot see what
      // the other one committed. (Under READ COMMITTED the same hole exists
      // only while two commits overlap, which a test cannot schedule.)
      await first.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
      await second.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
      await second.query(`SELECT count(*) FROM organization_members WHERE organization_id = $1`, [organization.id]);
      await demote(first, organization.owners[0]!);
      await demote(second, organization.owners[1]!); // not blocked any more
      await first.query("COMMIT");
      // Still sees the first transaction's owner as present, and passes.
      await second.query("COMMIT");

      expect(await activeOwners(organization.id)).toBe(0);
    } finally {
      first.release();
      second.release();
      for (const name of serializers) await pool.query(`ALTER TABLE organization_members ENABLE TRIGGER "${name}"`);
      // Leave no ownerless organization behind for other tests to find.
      await pool.query(`UPDATE organizations SET deleted_at = now() WHERE id = $1`, [organization.id]);
    }

    const { rows } = await pool.query<{ enabled: string }>(
      `SELECT tgenabled::text AS enabled FROM pg_trigger WHERE tgname = ANY($1)`,
      [serializers],
    );
    expect(rows.map((row) => row.enabled)).toEqual(["O", "O"]);
  });
});

describe("the application's own operations still work, and are also protected", () => {
  it("transferOwnership succeeds through the service", async () => {
    const org = await createOrg(await createUser());
    const successor = await addMember(org.id, "MANAGER");

    await transferOwnership(await contextFor(org.owner, org.slug), successor.memberId);

    expect(await activeOwners(org.id)).toBe(1);
  });

  it("the service still refuses the last owner before the database has to", async () => {
    const org = await createOrg(await createUser());
    await expectDomainError(leaveOrganization(await contextFor(org.owner, org.slug)), "conflict", "last_owner");
  });

  it("deleting an organization through the service is unaffected", async () => {
    const org = await createOrg(await createUser());
    await deleteOrganization(await contextFor(org.owner, org.slug), org.slug);

    const { rows } = await pool.query(`SELECT deleted_at FROM organizations WHERE id = $1`, [org.id]);
    expect(rows[0].deleted_at).not.toBeNull();
  });

  it("code that skips the service rules and writes through Prisma is stopped by the database", async () => {
    const org = await createOrg(await createUser());

    let caught: unknown;
    try {
      await db().organizationMember.update({ where: { id: org.owner.memberId }, data: { role: "EMPLOYEE" } });
    } catch (error) {
      caught = error;
    }

    expect(caught, "the update should have been rejected").toBeDefined();
    // Recognisable by code, so application code can map it.
    expect(getSqlState(caught)).toBe(SqlState.organizationWithoutOwner);
    expect(await activeOwners(org.id)).toBe(1);
  });

  it("an interactive Prisma transaction that would leave no owner fails as a whole", async () => {
    const org = await createOrg(await createUser());
    const admin = await addMember(org.id, "ADMIN");

    await expect(
      db().$transaction(async (tx) => {
        await tx.organizationMember.update({ where: { id: org.owner.memberId }, data: { status: "SUSPENDED" } });
        await tx.organizationMember.update({ where: { id: admin.memberId }, data: { jobTitle: "Acting lead" } });
      }),
    ).rejects.toBeDefined();

    expect(await activeOwners(org.id)).toBe(1);
    const row = await db().organizationMember.findUniqueOrThrow({ where: { id: admin.memberId } });
    expect(row.jobTitle).toBeNull();
  });

  it("creating an organization without its owner through Prisma is rejected", async () => {
    const slug = `own-${randomUUID().replaceAll("-", "").slice(0, 12)}`;

    await expect(db().organization.create({ data: { name: "Ownerless", slug } })).rejects.toBeDefined();

    expect(await db().organization.findUnique({ where: { slug } })).toBeNull();
  });
});
