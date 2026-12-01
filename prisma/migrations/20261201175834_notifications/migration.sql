-- CreateEnum
CREATE TYPE "notification_type" AS ENUM ('PROJECT_MEMBER_ADDED', 'PROJECT_STATUS_CHANGED', 'TASK_ASSIGNED', 'TASK_STATUS_CHANGED', 'EXPENSE_SUBMITTED', 'EXPENSE_APPROVED', 'EXPENSE_REJECTED', 'EXPENSE_PAID', 'PAYMENT_RECORDED', 'PAYMENT_REVERSED', 'INVITATION_ACCEPTED', 'ROLE_CHANGED');

-- CreateEnum
CREATE TYPE "notification_category" AS ENUM ('WORK', 'EXPENSES', 'FINANCE', 'ACCOUNT');

-- CreateTable
CREATE TABLE "notifications" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "recipient_member_id" UUID NOT NULL,
    "actor_member_id" UUID,
    "type" "notification_type" NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT,
    "entity_type" TEXT NOT NULL,
    "entity_id" UUID NOT NULL,
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "read_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "notifications_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notification_preferences" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "member_id" UUID NOT NULL,
    "category" "notification_category" NOT NULL,
    "enabled" BOOLEAN NOT NULL,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "notification_preferences_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "notifications_organization_id_recipient_member_id_created_a_idx" ON "notifications"("organization_id", "recipient_member_id", "created_at" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "notifications_organization_id_id_key" ON "notifications"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "notification_preferences_organization_id_id_key" ON "notification_preferences"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "notification_preferences_organization_id_member_id_category_key" ON "notification_preferences"("organization_id", "member_id", "category");

-- AddForeignKey
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_organization_id_recipient_member_id_fkey" FOREIGN KEY ("organization_id", "recipient_member_id") REFERENCES "organization_members"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_organization_id_actor_member_id_fkey" FOREIGN KEY ("organization_id", "actor_member_id") REFERENCES "organization_members"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification_preferences" ADD CONSTRAINT "notification_preferences_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification_preferences" ADD CONSTRAINT "notification_preferences_organization_id_member_id_fkey" FOREIGN KEY ("organization_id", "member_id") REFERENCES "organization_members"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ===========================================================================
-- HAND-WRITTEN SECTION
--
-- Not expressible in schema.prisma, and invisible to it. Listed in
-- tests/integration/support/schema-contract.ts.
--
-- This migration only creates new types, tables and the objects below. It
-- changes no existing table and no existing row. In particular it does not
-- touch activity_logs or its append-only triggers.
--
-- What the database holds for itself, whoever writes to it:
--
--   * a notification has a bounded, non-blank title, and is about one of the
--     kinds of record the application notifies about;
--   * nobody is notified of their own action;
--   * at most one UNREAD notification per recipient, type and record: a
--     repeated or retried event cannot pile up duplicates;
--   * a notification's recipient, type and record never change, and once it
--     has been read nothing about it changes (NX011);
--   * the ACCOUNT category cannot be switched off.
-- ===========================================================================

ALTER TABLE "notifications"
  ADD CONSTRAINT "notifications_text_check"
  CHECK (
    btrim("title") <> '' AND char_length("title") <= 200
    AND ("body" IS NULL OR (btrim("body") <> '' AND char_length("body") <= 500))
    AND "entity_type" IN ('project', 'task', 'expense', 'invoice', 'member', 'invitation')
  );

-- Read after it was created, or not read.
ALTER TABLE "notifications"
  ADD CONSTRAINT "notifications_read_check"
  CHECK ("read_at" IS NULL OR "read_at" >= "created_at");

-- Nobody is notified of what they did themselves.
ALTER TABLE "notifications"
  ADD CONSTRAINT "notifications_not_self_check"
  CHECK ("actor_member_id" IS NULL OR "actor_member_id" <> "recipient_member_id");

-- One unread notification per recipient, type and record. The application
-- inserts with ON CONFLICT on this index, so a second event of the same kind
-- about the same record refreshes the unread notification; two requests
-- racing each other cannot both insert. It is also the index behind the
-- unread count.
CREATE UNIQUE INDEX "notifications_unread_key"
  ON "notifications" ("organization_id", "recipient_member_id", "type", "entity_id")
  WHERE "read_at" IS NULL;

-- Account notices are not optional.
ALTER TABLE "notification_preferences"
  ADD CONSTRAINT "notification_preferences_mandatory_check"
  CHECK ("category" <> 'ACCOUNT' OR "enabled");

-- organization_id immutability, as on every tenant-owned table.
CREATE TRIGGER "notifications_organization_id_immutable"
  BEFORE UPDATE ON "notifications"
  FOR EACH ROW WHEN (OLD."organization_id" IS DISTINCT FROM NEW."organization_id")
  EXECUTE FUNCTION "nexus_forbid_organization_id_change"();

CREATE TRIGGER "notification_preferences_organization_id_immutable"
  BEFORE UPDATE ON "notification_preferences"
  FOR EACH ROW WHEN (OLD."organization_id" IS DISTINCT FROM NEW."organization_id")
  EXECUTE FUNCTION "nexus_forbid_organization_id_change"();

-- ---------------------------------------------------------------------------
-- NX011: a notification stays the notification it was.
--
-- Who it is for, what kind it is and which record it is about never change:
-- a notification cannot be redirected to another person or made to point at
-- another record. While it is unread its text may be refreshed (that is how
-- a repeated event is folded into it) and it may be marked read. Once read,
-- it is fixed: it cannot be marked unread again and its text cannot change.
-- Deleting is allowed: notifications are personal, not an audit record, and
-- are removed when their recipient's membership ends.
-- ---------------------------------------------------------------------------
CREATE FUNCTION "nexus_guard_notification"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."recipient_member_id" IS DISTINCT FROM OLD."recipient_member_id"
     OR NEW."type" IS DISTINCT FROM OLD."type"
     OR NEW."entity_type" IS DISTINCT FROM OLD."entity_type"
     OR NEW."entity_id" IS DISTINCT FROM OLD."entity_id" THEN
    RAISE EXCEPTION 'notification "%": its recipient, type and record cannot be changed', OLD."id" USING ERRCODE = 'NX011';
  END IF;
  IF OLD."read_at" IS NOT NULL THEN
    RAISE EXCEPTION 'notification "%" has been read and cannot be changed', OLD."id" USING ERRCODE = 'NX011';
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER "notifications_immutable"
  BEFORE UPDATE ON "notifications"
  FOR EACH ROW EXECUTE FUNCTION "nexus_guard_notification"();