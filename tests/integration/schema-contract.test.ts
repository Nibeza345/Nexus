import { readdirSync } from "node:fs";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createTestPool } from "./support/database";
import { runPrisma } from "./support/global-setup";
import {
  cascadingForeignKeys,
  deferredForeignKeys,
  checkConstraints,
  enums,
  globalTables,
  immutabilityTriggerName,
  partialIndexes,
  tenantTables,
  triggerFunctions,
  triggers,
  type TriggerEvent,
} from "./support/schema-contract";
import { resolveTestDatabaseUrl } from "./support/test-database";

/**
 * Compares the live catalog of a database built purely from the migrations
 * with the schema contract. These tests are the safety net for everything
 * Prisma cannot see.
 */

interface ForeignKey {
  name: string;
  table: string;
  foreignTable: string;
  onDelete: string;
  columns: string[];
  foreignColumns: string[];
}

interface Index {
  name: string;
  table: string;
  unique: boolean;
  predicate: string | null;
  columns: string[];
}

let pool: pg.Pool;
let foreignKeys: ForeignKey[];
let indexes: Index[];

const sorted = (values: Iterable<string>) => [...values].sort();

beforeAll(async () => {
  pool = createTestPool();

  foreignKeys = (
    await pool.query<ForeignKey>(`
      SELECT c.conname AS name,
             rel.relname AS "table",
             frel.relname AS "foreignTable",
             c.confdeltype::text AS "onDelete",
             (SELECT array_agg(a.attname::text ORDER BY k.ord)
                FROM unnest(c.conkey) WITH ORDINALITY k(attnum, ord)
                JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum) AS columns,
             (SELECT array_agg(a.attname::text ORDER BY k.ord)
                FROM unnest(c.confkey) WITH ORDINALITY k(attnum, ord)
                JOIN pg_attribute a ON a.attrelid = c.confrelid AND a.attnum = k.attnum) AS "foreignColumns"
        FROM pg_constraint c
        JOIN pg_class rel ON rel.oid = c.conrelid
        JOIN pg_class frel ON frel.oid = c.confrelid
        JOIN pg_namespace n ON n.oid = rel.relnamespace
       WHERE c.contype = 'f' AND n.nspname = 'public'`)
  ).rows;

  indexes = (
    await pool.query<Index>(`
      SELECT i.relname AS name,
             t.relname AS "table",
             ix.indisunique AS "unique",
             pg_get_expr(ix.indpred, ix.indrelid) AS predicate,
             (SELECT array_agg(a.attname::text ORDER BY k.ord)
                FROM unnest(ix.indkey::int2[]) WITH ORDINALITY k(attnum, ord)
                JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = k.attnum) AS columns
        FROM pg_index ix
        JOIN pg_class i ON i.oid = ix.indexrelid
        JOIN pg_class t ON t.oid = ix.indrelid
        JOIN pg_namespace n ON n.oid = t.relnamespace
       WHERE n.nspname = 'public'`)
  ).rows;
});

afterAll(async () => {
  await pool.end();
});

describe("migrations", () => {
  it("every migration on disk is applied, and none failed or was rolled back", async () => {
    const onDisk = readdirSync("prisma/migrations", { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name);
    const { rows } = await pool.query<{
      name: string;
      finished: boolean;
      rolledBack: boolean;
    }>(`SELECT migration_name AS name,
               finished_at IS NOT NULL AS finished,
               rolled_back_at IS NOT NULL AS "rolledBack"
          FROM _prisma_migrations`);

    expect(sorted(rows.map((row) => row.name))).toEqual(sorted(onDisk));
    expect(rows.filter((row) => !row.finished || row.rolledBack)).toEqual([]);
  });

  it("Prisma reports no difference between the migrated database and schema.prisma", () => {
    // --exit-code makes the CLI exit with 2 (and execFileSync throw) when the
    // diff is not empty.
    const output = runPrisma(
      [
        "migrate",
        "diff",
        "--from-config-datasource",
        "--to-schema",
        "prisma/schema.prisma",
        "--exit-code",
      ],
      resolveTestDatabaseUrl(),
    );
    expect(output).toMatch(/No difference detected|empty migration/i);
  });
});

describe("table classification", () => {
  it("every table is classified as global or tenant-owned", async () => {
    const { rows } = await pool.query<{ name: string }>(
      `SELECT tablename AS name FROM pg_tables
        WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`,
    );
    expect(sorted(rows.map((row) => row.name))).toEqual(
      sorted([...globalTables, ...tenantTables]),
    );
  });

  it("exactly the tenant-owned tables have an organization_id column", async () => {
    const { rows } = await pool.query<{
      table: string;
      type: string;
      nullable: string;
    }>(
      `SELECT table_name AS "table", data_type AS type, is_nullable AS nullable
         FROM information_schema.columns
        WHERE table_schema = 'public' AND column_name = 'organization_id'`,
    );
    expect(sorted(rows.map((row) => row.table))).toEqual(sorted(tenantTables));
    for (const row of rows) {
      expect(row, row.table).toMatchObject({ type: "uuid", nullable: "NO" });
    }
  });
});

describe.each(tenantTables)("tenant-owned table %s", (table) => {
  it("references organizations with ON DELETE RESTRICT", () => {
    const fk = foreignKeys.find(
      (key) =>
        key.table === table &&
        key.foreignTable === "organizations" &&
        key.columns.length === 1 &&
        key.columns[0] === "organization_id",
    );
    expect(fk, "foreign key to organizations").toBeDefined();
    expect(fk?.foreignColumns).toEqual(["id"]);
    expect(fk?.onDelete).toBe("r");
  });

  it("has UNIQUE (organization_id, id) so children can reference it safely", () => {
    const match = indexes.find(
      (index) =>
        index.table === table &&
        index.unique &&
        index.predicate === null &&
        index.columns.join(",") === "organization_id,id",
    );
    expect(match, "unique index on (organization_id, id)").toBeDefined();
  });

  it("has an organization_id immutability trigger in the contract", () => {
    const contract = triggers[immutabilityTriggerName(table)];
    expect(contract).toMatchObject({
      table,
      function: "nexus_forbid_organization_id_change",
      events: ["UPDATE"],
      conditional: true,
    });
  });
});

describe("foreign keys", () => {
  it("every reference between tenant-owned tables carries organization_id on both sides", () => {
    const tenant = new Set<string>(tenantTables);
    const betweenTenants = foreignKeys.filter(
      (key) => tenant.has(key.table) && tenant.has(key.foreignTable),
    );
    // Guards against the assertion below passing vacuously.
    expect(betweenTenants.length).toBeGreaterThanOrEqual(3);

    const unsafe = betweenTenants.filter((key) => {
      const position = key.columns.indexOf("organization_id");
      return position === -1 || key.foreignColumns[position] !== "organization_id";
    });
    expect(unsafe).toEqual([]);
  });

  it("only the allow-listed foreign keys cascade deletes; none use SET NULL or SET DEFAULT", () => {
    const cascading = foreignKeys.filter((key) => key.onDelete === "c");
    expect(sorted(cascading.map((key) => key.name))).toEqual(
      sorted(cascadingForeignKeys),
    );
    // 'r' = RESTRICT, 'c' = CASCADE. ('a' NO ACTION, 'n' SET NULL, 'd' SET DEFAULT.)
    // NO ACTION is allowed only for the allow-listed deferred keys, checked below.
    const deferred = new Set<string>(deferredForeignKeys);
    expect(foreignKeys.filter((key) => !["r", "c"].includes(key.onDelete) && !deferred.has(key.name))).toEqual([]);
  });

  it("exactly the allow-listed foreign keys are deferred, and those refuse deletes (NO ACTION)", async () => {
    const { rows } = await pool.query<{ name: string; on_delete: string; initially_deferred: boolean }>(
      `SELECT c.conname AS name, c.confdeltype AS on_delete, c.condeferred AS initially_deferred
         FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace
        WHERE c.contype = 'f' AND n.nspname = 'public' AND c.condeferrable`,
    );
    expect(sorted(rows.map((row) => row.name))).toEqual(sorted(deferredForeignKeys));
    for (const row of rows) expect(row).toMatchObject({ on_delete: "a", initially_deferred: true });
  });
});

describe("columns", () => {
  it("every id column is a native uuid with no database default", async () => {
    const { rows } = await pool.query<{
      table: string;
      type: string;
      nullable: string;
      default: string | null;
    }>(
      `SELECT table_name AS "table", data_type AS type, is_nullable AS nullable,
              column_default AS "default"
         FROM information_schema.columns
        WHERE table_schema = 'public' AND column_name = 'id'
          AND table_name <> '_prisma_migrations'`,
    );
    expect(rows).toHaveLength(globalTables.length + tenantTables.length);
    for (const row of rows) {
      expect(row, row.table).toMatchObject({
        type: "uuid",
        nullable: "NO",
        default: null,
      });
    }
  });

  it("no column stores a timestamp without a time zone", async () => {
    const { rows } = await pool.query(
      `SELECT table_name, column_name FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name <> '_prisma_migrations'
          AND data_type = 'timestamp without time zone'`,
    );
    expect(rows).toEqual([]);
  });
});

describe("enums", () => {
  it("match the contract, in order", async () => {
    const { rows } = await pool.query<{ name: string; labels: string[] }>(
      `SELECT t.typname::text AS name,
              array_agg(e.enumlabel::text ORDER BY e.enumsortorder) AS labels
         FROM pg_type t
         JOIN pg_enum e ON e.enumtypid = t.oid
         JOIN pg_namespace n ON n.oid = t.typnamespace
        WHERE n.nspname = 'public'
        GROUP BY t.typname`,
    );
    expect(Object.fromEntries(rows.map((row) => [row.name, row.labels]))).toEqual(enums);
  });
});

describe("hand-written CHECK constraints", () => {
  it("are exactly the ones in the contract, on the right tables, with the right definitions", async () => {
    const { rows } = await pool.query<{
      name: string;
      table: string;
      definition: string;
      validated: boolean;
    }>(
      `SELECT c.conname AS name, rel.relname AS "table",
              pg_get_constraintdef(c.oid) AS definition,
              c.convalidated AS validated
         FROM pg_constraint c
         JOIN pg_class rel ON rel.oid = c.conrelid
         JOIN pg_namespace n ON n.oid = rel.relnamespace
        WHERE c.contype = 'c' AND n.nspname = 'public'`,
    );

    expect(sorted(rows.map((row) => row.name))).toEqual(
      sorted(Object.keys(checkConstraints)),
    );
    for (const row of rows) {
      const contract = checkConstraints[row.name];
      expect(row.table, row.name).toBe(contract?.table);
      expect(row.validated, `${row.name} is validated`).toBe(true);
      for (const fragment of contract?.definition ?? []) {
        expect(row.definition, row.name).toContain(fragment);
      }
    }
  });
});

describe("partial indexes", () => {
  it("are exactly the ones in the contract", () => {
    const partial = indexes.filter((index) => index.predicate !== null);
    expect(sorted(partial.map((index) => index.name))).toEqual(
      sorted(Object.keys(partialIndexes)),
    );
    for (const index of partial) {
      expect(
        {
          table: index.table,
          unique: index.unique,
          columns: index.columns,
          predicate: index.predicate,
        },
        index.name,
      ).toEqual(partialIndexes[index.name]);
    }
  });
});

describe("triggers", () => {
  it("the trigger functions exist", async () => {
    const { rows } = await pool.query<{ name: string }>(
      `SELECT p.proname::text AS name
         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public' AND p.prorettype = 'trigger'::regtype`,
    );
    expect(sorted(rows.map((row) => row.name))).toEqual(sorted(triggerFunctions));
  });

  it("are exactly the ones in the contract, enabled, with the right timing, level, events and function", async () => {
    const { rows } = await pool.query<{
      name: string;
      table: string;
      function: string;
      type: number;
      enabled: string;
      conditional: boolean;
      deferred: boolean;
    }>(
      `SELECT t.tgname::text AS name, rel.relname::text AS "table",
              p.proname::text AS function, t.tgtype::int AS type,
              t.tgenabled::text AS enabled, t.tgqual IS NOT NULL AS conditional,
              (t.tgdeferrable AND t.tginitdeferred) AS deferred
         FROM pg_trigger t
         JOIN pg_class rel ON rel.oid = t.tgrelid
         JOIN pg_proc p ON p.oid = t.tgfoid
         JOIN pg_namespace n ON n.oid = rel.relnamespace
        WHERE n.nspname = 'public' AND NOT t.tgisinternal`,
    );

    // pg_trigger.tgtype bit mask.
    const ROW = 1, BEFORE = 2, INSERT = 4, DELETE = 8, UPDATE = 16, TRUNCATE = 32;
    const eventBits: [number, TriggerEvent][] = [
      [INSERT, "INSERT"],
      [UPDATE, "UPDATE"],
      [DELETE, "DELETE"],
      [TRUNCATE, "TRUNCATE"],
    ];
    const actual = Object.fromEntries(
      rows.map((row) => [
        row.name,
        {
          table: row.table,
          function: row.function,
          timing: row.type & BEFORE ? "BEFORE" : "AFTER",
          level: row.type & ROW ? "ROW" : "STATEMENT",
          events: eventBits.filter(([bit]) => row.type & bit).map(([, event]) => event),
          conditional: row.conditional,
          deferred: row.deferred,
          enabled: row.enabled,
        },
      ]),
    );
    const expected = Object.fromEntries(
      Object.entries(triggers).map(([name, contract]) => [
        name,
        // 'O' = fires in normal operation (not disabled, not replica-only).
        { ...contract, events: [...contract.events], deferred: contract.deferred ?? false, enabled: "O" },
      ]),
    );
    expect(actual).toEqual(expected);
  });
});
