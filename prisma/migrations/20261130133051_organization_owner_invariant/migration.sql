-- ===========================================================================
-- Organization ownership invariant, enforced by PostgreSQL
--
--   Every organization that is not soft-deleted has at least one member with
--   role = 'OWNER' and status = 'ACTIVE' at the moment a transaction commits.
--
-- Until now this was guaranteed only by the application's locked
-- transactions. This migration makes the database refuse any commit that
-- breaks it, whoever issues the SQL.
--
-- HAND-WRITTEN: none of this is expressible in schema.prisma. The objects are
-- listed in tests/integration/support/schema-contract.ts and asserted against
-- the catalog by the schema-contract tests.
--
-- Design
-- ------
-- Two parts, and the second is what makes the first correct.
--
-- 1. A DEFERRED check at commit ("is there still an active owner?").
--    Deferred, so that inside one transaction the invariant may be broken
--    temporarily: create an organization and then its owner, or demote one
--    owner and then promote another.
--
-- 2. Serialization of the transactions that could break it.
--    A commit-time count is not enough by itself. Under READ COMMITTED two
--    transactions could each remove a different owner, each see the other's
--    owner as still present (uncommitted changes are invisible), both pass
--    the check, and both commit, leaving no owner. So every statement that
--    takes an active owner away first UPDATEs the organization row. That
--    row is the serialization point:
--      - READ COMMITTED: the second transaction blocks on the row until the
--        first commits. Its deferred check then runs with a fresh snapshot,
--        sees the first transaction's change, and fails.
--      - REPEATABLE READ / SERIALIZABLE: the second transaction's UPDATE of a
--        row changed by a concurrent, committed transaction raises a
--        serialization failure. A plain SELECT ... FOR UPDATE would NOT do
--        this (it does not change the row), and the check would then run
--        against a stale snapshot. That is why this is a real UPDATE.
--    The application takes the same row lock (SELECT ... FOR UPDATE) before
--    its own membership changes, so both paths meet on one lock.
--
-- Errors use the private SQLSTATE NX003 (see src/server/db/sqlstate.ts).
-- ===========================================================================

-- ---------------------------------------------------------------------------
-- Safety check: refuse to install the constraint over data that violates it.
-- Constraint triggers do not validate existing rows, so without this an
-- already-broken organization would go unnoticed until its next change.
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  violating integer;
BEGIN
  SELECT count(*) INTO violating
    FROM "organizations" o
   WHERE o."deleted_at" IS NULL
     AND NOT EXISTS (
       SELECT 1 FROM "organization_members" m
        WHERE m."organization_id" = o."id"
          AND m."role" = 'OWNER'
          AND m."status" = 'ACTIVE');

  IF violating > 0 THEN
    RAISE EXCEPTION
      '% organization(s) have no active owner. Assign an owner or soft-delete them before applying this migration.',
      violating;
  END IF;
END;
$$;

-- ---------------------------------------------------------------------------
-- 1. The deferred check
-- ---------------------------------------------------------------------------
CREATE FUNCTION "nexus_assert_organization_has_owner"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  org_id uuid;
  is_live boolean;
BEGIN
  IF TG_TABLE_NAME = 'organizations' THEN
    org_id := NEW."id";
  ELSIF TG_OP = 'DELETE' THEN
    org_id := OLD."organization_id";
  ELSE
    org_id := NEW."organization_id";
  END IF;

  -- State as of commit time, not as of the statement that queued this
  -- trigger: the organization may since have been deleted, or soft-deleted,
  -- in the same transaction.
  SELECT o."deleted_at" IS NULL INTO is_live
    FROM "organizations" o
   WHERE o."id" = org_id;

  -- No such organization any more, or it is soft-deleted: nothing to uphold.
  IF is_live IS NOT TRUE THEN
    RETURN NULL;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM "organization_members" m
     WHERE m."organization_id" = org_id
       AND m."role" = 'OWNER'
       AND m."status" = 'ACTIVE'
  ) THEN
    RAISE EXCEPTION 'organization % must have at least one active owner', org_id
      USING ERRCODE = 'NX003';
  END IF;

  RETURN NULL;
END;
$$;

-- Creating an organization, and restoring one from soft deletion. (Marking
-- one deleted also fires this; the function then finds it not live.)
CREATE CONSTRAINT TRIGGER "organizations_require_active_owner"
  AFTER INSERT OR UPDATE OF "deleted_at" ON "organizations"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION "nexus_assert_organization_has_owner"();

-- Any change to a membership: role, status, or the row itself.
CREATE CONSTRAINT TRIGGER "organization_members_require_active_owner"
  AFTER INSERT OR UPDATE OF "role", "status" OR DELETE ON "organization_members"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION "nexus_assert_organization_has_owner"();

-- ---------------------------------------------------------------------------
-- 2. Serialization: touch the organization row before an active owner is
--    demoted, suspended, removed or deleted.
-- ---------------------------------------------------------------------------
CREATE FUNCTION "nexus_serialize_owner_change"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  -- A real write (see the design notes above). Assigning a column to itself
  -- changes no data, but it does create a new row version, which is what
  -- makes concurrent transactions wait (READ COMMITTED) or fail
  -- (REPEATABLE READ and above) instead of proceeding on stale information.
  UPDATE "organizations" SET "name" = "name" WHERE "id" = OLD."organization_id";

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;

-- Fires only when the row is an active owner beforehand and will not be one
-- afterwards. Promotions and changes to other members take no extra lock.
CREATE TRIGGER "organization_members_serialize_owner_update"
  BEFORE UPDATE OF "role", "status" ON "organization_members"
  FOR EACH ROW
  WHEN (
    OLD."role" = 'OWNER' AND OLD."status" = 'ACTIVE'
    AND (NEW."role" <> 'OWNER' OR NEW."status" <> 'ACTIVE')
  )
  EXECUTE FUNCTION "nexus_serialize_owner_change"();

CREATE TRIGGER "organization_members_serialize_owner_delete"
  BEFORE DELETE ON "organization_members"
  FOR EACH ROW
  WHEN (OLD."role" = 'OWNER' AND OLD."status" = 'ACTIVE')
  EXECUTE FUNCTION "nexus_serialize_owner_change"();
