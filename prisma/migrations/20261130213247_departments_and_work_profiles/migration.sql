-- AlterTable
ALTER TABLE "departments" ADD COLUMN     "archived_at" TIMESTAMPTZ(3),
ADD COLUMN     "manager_member_id" UUID;

-- CreateIndex
CREATE INDEX "departments_organization_id_manager_member_id_idx" ON "departments"("organization_id", "manager_member_id");

-- CreateIndex
CREATE INDEX "departments_organization_id_archived_at_idx" ON "departments"("organization_id", "archived_at");

-- CreateIndex
CREATE INDEX "organization_members_organization_id_joined_at_idx" ON "organization_members"("organization_id", "joined_at");

-- AddForeignKey
ALTER TABLE "departments" ADD CONSTRAINT "departments_organization_id_manager_member_id_fkey" FOREIGN KEY ("organization_id", "manager_member_id") REFERENCES "organization_members"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ===========================================================================
-- HAND-WRITTEN SECTION
--
-- Not expressible in schema.prisma, and invisible to it. Listed in
-- tests/integration/support/schema-contract.ts.
--
-- This migration only adds columns, indexes, constraints and triggers. It
-- changes no existing row. If existing rows would violate a new rule it
-- stops with a message rather than altering them.
-- ===========================================================================

-- ---------------------------------------------------------------------------
-- Existing data must already satisfy the new rules.
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  offending integer;
BEGIN
  SELECT count(*) INTO offending FROM (
    SELECT 1 FROM "departments" GROUP BY "organization_id", lower("name") HAVING count(*) > 1
  ) duplicates;
  IF offending > 0 THEN
    RAISE EXCEPTION 'cannot make department names case-insensitively unique: % name(s) differ only by case within an organization. Rename them first.', offending;
  END IF;

  SELECT count(*) INTO offending FROM "departments"
   WHERE btrim("name") = '' OR char_length("name") > 80 OR char_length("description") > 2000;
  IF offending > 0 THEN
    RAISE EXCEPTION 'cannot add department constraints: % department(s) have a blank or over-long name or description.', offending;
  END IF;

  SELECT count(*) INTO offending FROM "organization_members"
   WHERE "job_title" IS NOT NULL AND (btrim("job_title") = '' OR char_length("job_title") > 120);
  IF offending > 0 THEN
    RAISE EXCEPTION 'cannot add the job title constraint: % member(s) have a blank or over-long job title.', offending;
  END IF;
END
$$;

-- ---------------------------------------------------------------------------
-- Value constraints.
-- ---------------------------------------------------------------------------

-- "Finance" and "finance" are the same department. Two organizations may
-- each have one: the index starts with organization_id.
CREATE UNIQUE INDEX "departments_organization_id_lower_name_key"
  ON "departments" ("organization_id", lower("name"));

ALTER TABLE "departments"
  ADD CONSTRAINT "departments_name_check"
  CHECK (btrim("name") <> '' AND char_length("name") <= 80);

ALTER TABLE "departments"
  ADD CONSTRAINT "departments_description_check"
  CHECK ("description" IS NULL OR char_length("description") <= 2000);

-- An archived department has no manager.
ALTER TABLE "departments"
  ADD CONSTRAINT "departments_archived_without_manager_check"
  CHECK ("archived_at" IS NULL OR "manager_member_id" IS NULL);

ALTER TABLE "organization_members"
  ADD CONSTRAINT "organization_members_job_title_check"
  CHECK ("job_title" IS NULL OR (btrim("job_title") <> '' AND char_length("job_title") <= 120));

-- ---------------------------------------------------------------------------
-- Rules that span two tables, checked at COMMIT:
--
--   NX005  a department's manager is an ACTIVE member of the organization
--   NX006  no member is assigned to an archived department
--
-- (That the manager and the department belong to the same organization as
-- the rows that reference them is already guaranteed by composite foreign
-- keys, which need no trigger.)
--
-- Each rule involves a row in "departments" and a row in
-- "organization_members", and either side can change. One function serves a
-- deferred constraint trigger on each table and always checks the state as
-- it is at COMMIT, not as it was when the trigger was queued.
--
-- Concurrency. Two transactions could each change one side and each see the
-- other side as it was. So every check that reads the OTHER table's row
-- takes a share lock on it (FOR SHARE). Changing that row needs a stronger
-- lock, so the two cannot overlap: whichever commits second sees what the
-- first did, and is refused (READ COMMITTED) or fails with a serialization
-- error (REPEATABLE READ and above).
--
--   - naming M as manager locks M's membership row; suspending M needs it;
--   - assigning someone to department D locks D's row; archiving D needs it.
--
-- Deferred, so several rows can change in one transaction: a manager can be
-- suspended and their departments released, or a department emptied and
-- archived, in any order of statements.
-- ---------------------------------------------------------------------------

CREATE FUNCTION "nexus_assert_department_invariants"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  current_manager uuid;
  current_archived timestamptz;
  member_status "member_status";
  member_department uuid;
BEGIN
  IF TG_TABLE_NAME = 'departments' THEN
    SELECT d."manager_member_id", d."archived_at" INTO current_manager, current_archived
      FROM "departments" d WHERE d."id" = NEW."id";
    IF NOT FOUND THEN
      RETURN NULL; -- deleted later in the same transaction
    END IF;

    IF current_manager IS NOT NULL THEN
      SELECT m."status" INTO member_status
        FROM "organization_members" m
       WHERE m."organization_id" = NEW."organization_id" AND m."id" = current_manager
         FOR SHARE;
      IF FOUND AND member_status <> 'ACTIVE' THEN
        RAISE EXCEPTION 'department "%" would be managed by a member who is not active', NEW."id"
          USING ERRCODE = 'NX005';
      END IF;
    END IF;

    IF current_archived IS NOT NULL AND EXISTS (
         SELECT 1 FROM "organization_members" m
          WHERE m."organization_id" = NEW."organization_id" AND m."department_id" = NEW."id") THEN
      RAISE EXCEPTION 'department "%" is archived and still has members assigned', NEW."id"
        USING ERRCODE = 'NX006';
    END IF;
  ELSE
    SELECT m."status", m."department_id" INTO member_status, member_department
      FROM "organization_members" m WHERE m."id" = NEW."id";
    IF NOT FOUND THEN
      RETURN NULL;
    END IF;

    IF member_status <> 'ACTIVE' AND EXISTS (
         SELECT 1 FROM "departments" d
          WHERE d."organization_id" = NEW."organization_id" AND d."manager_member_id" = NEW."id") THEN
      RAISE EXCEPTION 'member "%" manages a department and cannot stop being active', NEW."id"
        USING ERRCODE = 'NX005';
    END IF;

    IF member_department IS NOT NULL THEN
      SELECT d."archived_at" INTO current_archived
        FROM "departments" d
       WHERE d."organization_id" = NEW."organization_id" AND d."id" = member_department
         FOR SHARE;
      IF FOUND AND current_archived IS NOT NULL THEN
        RAISE EXCEPTION 'member "%" would be assigned to an archived department', NEW."id"
          USING ERRCODE = 'NX006';
      END IF;
    END IF;
  END IF;
  RETURN NULL;
END
$$;

CREATE CONSTRAINT TRIGGER "departments_consistent"
  AFTER INSERT OR UPDATE OF "manager_member_id", "archived_at" ON "departments"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION "nexus_assert_department_invariants"();

CREATE CONSTRAINT TRIGGER "organization_members_department_consistent"
  AFTER INSERT OR UPDATE OF "status", "department_id" ON "organization_members"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION "nexus_assert_department_invariants"();
