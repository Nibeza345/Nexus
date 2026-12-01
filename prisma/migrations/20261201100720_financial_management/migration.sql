-- CreateEnum
CREATE TYPE "invoice_status" AS ENUM ('DRAFT', 'ISSUED', 'PARTIALLY_PAID', 'PAID', 'VOID');

-- CreateEnum
CREATE TYPE "payment_method" AS ENUM ('BANK_TRANSFER', 'CASH', 'CARD', 'MOBILE_MONEY', 'CHEQUE', 'OTHER');

-- CreateEnum
CREATE TYPE "expense_status" AS ENUM ('DRAFT', 'SUBMITTED', 'APPROVED', 'REJECTED', 'PAID');

-- CreateTable
CREATE TABLE "clients" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "company_name" TEXT,
    "email" TEXT,
    "phone" TEXT,
    "billing_address" TEXT,
    "notes" TEXT,
    "archived_at" TIMESTAMPTZ(3),
    "created_by_member_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "clients_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "invoices" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "client_id" UUID NOT NULL,
    "number" TEXT,
    "status" "invoice_status" NOT NULL DEFAULT 'DRAFT',
    "currency" CHAR(3) NOT NULL,
    "issue_date" DATE,
    "due_date" DATE,
    "subtotal" DECIMAL(16,2) NOT NULL DEFAULT 0,
    "discount" DECIMAL(16,2) NOT NULL DEFAULT 0,
    "tax_rate" DECIMAL(6,3),
    "tax_amount" DECIMAL(16,2) NOT NULL DEFAULT 0,
    "total" DECIMAL(16,2) NOT NULL DEFAULT 0,
    "amount_paid" DECIMAL(16,2) NOT NULL DEFAULT 0,
    "notes" TEXT,
    "client_name" TEXT,
    "client_company" TEXT,
    "client_email" TEXT,
    "client_address" TEXT,
    "created_by_member_id" UUID NOT NULL,
    "issued_at" TIMESTAMPTZ(3),
    "voided_at" TIMESTAMPTZ(3),
    "void_reason" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "invoices_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "invoice_items" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "invoice_id" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "description" TEXT NOT NULL,
    "quantity" DECIMAL(12,3) NOT NULL,
    "unit_price" DECIMAL(16,2) NOT NULL,
    "line_total" DECIMAL(16,2) NOT NULL,

    CONSTRAINT "invoice_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payments" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "invoice_id" UUID NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "amount" DECIMAL(16,2) NOT NULL,
    "paid_on" DATE NOT NULL,
    "method" "payment_method" NOT NULL,
    "reference" TEXT,
    "notes" TEXT,
    "recorded_by_member_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reversed_at" TIMESTAMPTZ(3),
    "reversed_by_member_id" UUID,
    "reversal_reason" TEXT,

    CONSTRAINT "payments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "expense_categories" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "archived_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "expense_categories_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "expenses" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "vendor" TEXT,
    "receipt_reference" TEXT,
    "amount" DECIMAL(16,2) NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "category_id" UUID NOT NULL,
    "expense_date" DATE NOT NULL,
    "status" "expense_status" NOT NULL DEFAULT 'DRAFT',
    "submitted_by_member_id" UUID NOT NULL,
    "submitted_at" TIMESTAMPTZ(3),
    "reviewer_member_id" UUID,
    "reviewed_at" TIMESTAMPTZ(3),
    "rejection_reason" TEXT,
    "paid_at" TIMESTAMPTZ(3),
    "paid_by_member_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "expenses_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "clients_organization_id_archived_at_name_idx" ON "clients"("organization_id", "archived_at", "name");

-- CreateIndex
CREATE UNIQUE INDEX "clients_organization_id_id_key" ON "clients"("organization_id", "id");

-- CreateIndex
CREATE INDEX "invoices_organization_id_status_due_date_idx" ON "invoices"("organization_id", "status", "due_date");

-- CreateIndex
CREATE INDEX "invoices_organization_id_client_id_idx" ON "invoices"("organization_id", "client_id");

-- CreateIndex
CREATE INDEX "invoices_organization_id_issue_date_idx" ON "invoices"("organization_id", "issue_date");

-- CreateIndex
CREATE INDEX "invoices_organization_id_created_at_idx" ON "invoices"("organization_id", "created_at" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "invoices_organization_id_id_key" ON "invoices"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "invoices_organization_id_number_key" ON "invoices"("organization_id", "number");

-- CreateIndex
CREATE UNIQUE INDEX "invoices_organization_id_id_currency_key" ON "invoices"("organization_id", "id", "currency");

-- CreateIndex
CREATE UNIQUE INDEX "invoice_items_organization_id_id_key" ON "invoice_items"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "invoice_items_organization_id_invoice_id_position_key" ON "invoice_items"("organization_id", "invoice_id", "position");

-- CreateIndex
CREATE INDEX "payments_organization_id_invoice_id_idx" ON "payments"("organization_id", "invoice_id");

-- CreateIndex
CREATE INDEX "payments_organization_id_paid_on_idx" ON "payments"("organization_id", "paid_on");

-- CreateIndex
CREATE UNIQUE INDEX "payments_organization_id_id_key" ON "payments"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "expense_categories_organization_id_name_key" ON "expense_categories"("organization_id", "name");

-- CreateIndex
CREATE UNIQUE INDEX "expense_categories_organization_id_id_key" ON "expense_categories"("organization_id", "id");

-- CreateIndex
CREATE INDEX "expenses_organization_id_status_expense_date_idx" ON "expenses"("organization_id", "status", "expense_date");

-- CreateIndex
CREATE INDEX "expenses_organization_id_submitted_by_member_id_status_idx" ON "expenses"("organization_id", "submitted_by_member_id", "status");

-- CreateIndex
CREATE INDEX "expenses_organization_id_category_id_idx" ON "expenses"("organization_id", "category_id");

-- CreateIndex
CREATE INDEX "expenses_organization_id_created_at_idx" ON "expenses"("organization_id", "created_at" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "expenses_organization_id_id_key" ON "expenses"("organization_id", "id");

-- AddForeignKey
ALTER TABLE "clients" ADD CONSTRAINT "clients_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "clients" ADD CONSTRAINT "clients_organization_id_created_by_member_id_fkey" FOREIGN KEY ("organization_id", "created_by_member_id") REFERENCES "organization_members"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_organization_id_client_id_fkey" FOREIGN KEY ("organization_id", "client_id") REFERENCES "clients"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_organization_id_created_by_member_id_fkey" FOREIGN KEY ("organization_id", "created_by_member_id") REFERENCES "organization_members"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invoice_items" ADD CONSTRAINT "invoice_items_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invoice_items" ADD CONSTRAINT "invoice_items_organization_id_invoice_id_fkey" FOREIGN KEY ("organization_id", "invoice_id") REFERENCES "invoices"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_organization_id_invoice_id_currency_fkey" FOREIGN KEY ("organization_id", "invoice_id", "currency") REFERENCES "invoices"("organization_id", "id", "currency") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_organization_id_recorded_by_member_id_fkey" FOREIGN KEY ("organization_id", "recorded_by_member_id") REFERENCES "organization_members"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_organization_id_reversed_by_member_id_fkey" FOREIGN KEY ("organization_id", "reversed_by_member_id") REFERENCES "organization_members"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "expense_categories" ADD CONSTRAINT "expense_categories_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_organization_id_category_id_fkey" FOREIGN KEY ("organization_id", "category_id") REFERENCES "expense_categories"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_organization_id_submitted_by_member_id_fkey" FOREIGN KEY ("organization_id", "submitted_by_member_id") REFERENCES "organization_members"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_organization_id_reviewer_member_id_fkey" FOREIGN KEY ("organization_id", "reviewer_member_id") REFERENCES "organization_members"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_organization_id_paid_by_member_id_fkey" FOREIGN KEY ("organization_id", "paid_by_member_id") REFERENCES "organization_members"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ===========================================================================
-- HAND-WRITTEN SECTION
--
-- Not expressible in schema.prisma, and invisible to it. Listed in
-- tests/integration/support/schema-contract.ts.
--
-- This migration only creates new types, tables and the objects below. It
-- changes no existing table and no existing row.
--
-- What the database holds for itself, whoever writes to it:
--
--   * amounts are non-negative, and an invoice's figures agree with each
--     other (total = subtotal - discount + tax, paid <= total);
--   * an invoice's status agrees with its number, dates, client snapshot and
--     amount paid;
--   * once an invoice is issued, its contents cannot change (NX007): only
--     its payment state can move, and it can be voided;
--   * a payment is never edited or deleted; it can be reversed, once (NX008);
--   * at COMMIT, an invoice's subtotal equals the sum of its lines and its
--     amount paid equals the sum of its payments that are not reversed
--     (NX009). So an invoice cannot be overpaid, and its totals cannot be
--     set to something its lines do not add up to;
--   * an expense's reviewer is never its submitter; its status agrees with
--     its review and payment columns; a paid expense cannot change (NX010).
-- ===========================================================================

-- ---------------------------------------------------------------------------
-- Clients
-- ---------------------------------------------------------------------------
ALTER TABLE "clients"
  ADD CONSTRAINT "clients_text_check"
  CHECK (
    btrim("name") <> '' AND char_length("name") <= 120
    AND ("company_name" IS NULL OR char_length("company_name") <= 160)
    AND ("email" IS NULL OR char_length("email") <= 254)
    AND ("phone" IS NULL OR char_length("phone") <= 40)
    AND ("billing_address" IS NULL OR char_length("billing_address") <= 1000)
    AND ("notes" IS NULL OR char_length("notes") <= 2000)
  );

-- ---------------------------------------------------------------------------
-- Invoices
-- ---------------------------------------------------------------------------
ALTER TABLE "invoices"
  ADD CONSTRAINT "invoices_currency_check" CHECK ("currency" ~ '^[A-Z]{3}$');

ALTER TABLE "invoices"
  ADD CONSTRAINT "invoices_number_check"
  CHECK ("number" IS NULL OR "number" ~ '^INV-[0-9]{4}-[0-9]{6,}$');

-- The figures agree with each other. Nothing can store a total that is not
-- subtotal - discount + tax, or a payment total above the invoice total.
ALTER TABLE "invoices"
  ADD CONSTRAINT "invoices_amounts_check"
  CHECK (
    "subtotal" >= 0 AND "discount" >= 0 AND "tax_amount" >= 0 AND "total" >= 0 AND "amount_paid" >= 0
    AND "discount" <= "subtotal"
    AND "total" = "subtotal" - "discount" + "tax_amount"
    AND "amount_paid" <= "total"
    -- Written with IS NOT NULL on purpose: a CHECK passes when its condition
    -- is NULL, so "tax_rate >= 0" alone would let a tax amount through with
    -- no rate behind it.
    AND (("tax_rate" IS NULL AND "tax_amount" = 0)
         OR ("tax_rate" IS NOT NULL AND "tax_rate" >= 0 AND "tax_rate" <= 100))
  );

ALTER TABLE "invoices"
  ADD CONSTRAINT "invoices_dates_check"
  CHECK ("issue_date" IS NULL OR "due_date" IS NULL OR "due_date" >= "issue_date");

ALTER TABLE "invoices"
  ADD CONSTRAINT "invoices_text_check"
  CHECK (
    ("notes" IS NULL OR char_length("notes") <= 2000)
    AND ("void_reason" IS NULL OR (btrim("void_reason") <> '' AND char_length("void_reason") <= 500))
  );

-- The status is not a free label. A draft has no number and no payments; an
-- issued invoice has a number, dates, a client snapshot and a positive
-- total; and which of ISSUED / PARTIALLY_PAID / PAID it is follows from the
-- amount paid. A void invoice has nothing paid against it.
ALTER TABLE "invoices"
  ADD CONSTRAINT "invoices_status_check"
  CHECK (
    ("status" = 'DRAFT'
       AND "number" IS NULL AND "issued_at" IS NULL AND "voided_at" IS NULL AND "void_reason" IS NULL
       AND "amount_paid" = 0)
    OR
    ("status" <> 'DRAFT'
       AND "number" IS NOT NULL AND "issued_at" IS NOT NULL
       AND "issue_date" IS NOT NULL AND "due_date" IS NOT NULL
       AND "client_name" IS NOT NULL AND "total" > 0
       AND (
         ("status" = 'ISSUED' AND "amount_paid" = 0 AND "voided_at" IS NULL AND "void_reason" IS NULL)
         OR ("status" = 'PARTIALLY_PAID' AND "amount_paid" > 0 AND "amount_paid" < "total"
               AND "voided_at" IS NULL AND "void_reason" IS NULL)
         OR ("status" = 'PAID' AND "amount_paid" = "total" AND "voided_at" IS NULL AND "void_reason" IS NULL)
         OR ("status" = 'VOID' AND "amount_paid" = 0 AND "voided_at" IS NOT NULL AND "void_reason" IS NOT NULL)
       ))
  );

ALTER TABLE "invoice_items"
  ADD CONSTRAINT "invoice_items_values_check"
  CHECK (
    "quantity" > 0 AND "unit_price" >= 0 AND "line_total" >= 0 AND "position" >= 1
    AND btrim("description") <> '' AND char_length("description") <= 500
  );

-- ---------------------------------------------------------------------------
-- Payments
-- ---------------------------------------------------------------------------
ALTER TABLE "payments"
  ADD CONSTRAINT "payments_values_check"
  CHECK (
    "amount" > 0 AND "currency" ~ '^[A-Z]{3}$'
    AND ("reference" IS NULL OR char_length("reference") <= 120)
    AND ("notes" IS NULL OR char_length("notes") <= 1000)
  );

-- A reversal is recorded whole, or not at all.
ALTER TABLE "payments"
  ADD CONSTRAINT "payments_reversal_check"
  CHECK (
    ("reversed_at" IS NULL AND "reversed_by_member_id" IS NULL AND "reversal_reason" IS NULL)
    OR ("reversed_at" IS NOT NULL AND "reversed_by_member_id" IS NOT NULL
          AND "reversal_reason" IS NOT NULL AND btrim("reversal_reason") <> ''
          AND char_length("reversal_reason") <= 500)
  );

-- ---------------------------------------------------------------------------
-- Expenses
-- ---------------------------------------------------------------------------
CREATE UNIQUE INDEX "expense_categories_organization_id_lower_name_key"
  ON "expense_categories" ("organization_id", lower("name"));

ALTER TABLE "expense_categories"
  ADD CONSTRAINT "expense_categories_name_check"
  CHECK (btrim("name") <> '' AND char_length("name") <= 80);

ALTER TABLE "expenses"
  ADD CONSTRAINT "expenses_values_check"
  CHECK (
    "amount" > 0 AND "currency" ~ '^[A-Z]{3}$'
    AND btrim("title") <> '' AND char_length("title") <= 160
    AND ("description" IS NULL OR char_length("description") <= 2000)
    AND ("vendor" IS NULL OR char_length("vendor") <= 160)
    AND ("receipt_reference" IS NULL OR char_length("receipt_reference") <= 120)
    AND ("rejection_reason" IS NULL OR char_length("rejection_reason") <= 500)
  );

-- Nobody reviews their own expense. Not a rule the application could forget.
ALTER TABLE "expenses"
  ADD CONSTRAINT "expenses_no_self_review_check"
  CHECK ("reviewer_member_id" IS NULL OR "reviewer_member_id" <> "submitted_by_member_id");

-- The status agrees with what has happened to the expense.
ALTER TABLE "expenses"
  ADD CONSTRAINT "expenses_status_check"
  CHECK (
    ("status" = 'DRAFT'
       AND "submitted_at" IS NULL AND "reviewer_member_id" IS NULL AND "reviewed_at" IS NULL
       AND "rejection_reason" IS NULL AND "paid_at" IS NULL AND "paid_by_member_id" IS NULL)
    OR ("status" = 'SUBMITTED'
       AND "submitted_at" IS NOT NULL AND "reviewer_member_id" IS NULL AND "reviewed_at" IS NULL
       AND "rejection_reason" IS NULL AND "paid_at" IS NULL AND "paid_by_member_id" IS NULL)
    OR ("status" = 'APPROVED'
       AND "submitted_at" IS NOT NULL AND "reviewer_member_id" IS NOT NULL AND "reviewed_at" IS NOT NULL
       AND "rejection_reason" IS NULL AND "paid_at" IS NULL AND "paid_by_member_id" IS NULL)
    OR ("status" = 'REJECTED'
       AND "submitted_at" IS NOT NULL AND "reviewer_member_id" IS NOT NULL AND "reviewed_at" IS NOT NULL
       AND "rejection_reason" IS NOT NULL AND btrim("rejection_reason") <> ''
       AND "paid_at" IS NULL AND "paid_by_member_id" IS NULL)
    OR ("status" = 'PAID'
       AND "submitted_at" IS NOT NULL AND "reviewer_member_id" IS NOT NULL AND "reviewed_at" IS NOT NULL
       AND "rejection_reason" IS NULL AND "paid_at" IS NOT NULL AND "paid_by_member_id" IS NOT NULL)
  );

-- ---------------------------------------------------------------------------
-- organization_id immutability, as on every tenant-owned table.
-- ---------------------------------------------------------------------------
CREATE TRIGGER "clients_organization_id_immutable"
  BEFORE UPDATE ON "clients"
  FOR EACH ROW WHEN (OLD."organization_id" IS DISTINCT FROM NEW."organization_id")
  EXECUTE FUNCTION "nexus_forbid_organization_id_change"();

CREATE TRIGGER "invoices_organization_id_immutable"
  BEFORE UPDATE ON "invoices"
  FOR EACH ROW WHEN (OLD."organization_id" IS DISTINCT FROM NEW."organization_id")
  EXECUTE FUNCTION "nexus_forbid_organization_id_change"();

CREATE TRIGGER "invoice_items_organization_id_immutable"
  BEFORE UPDATE ON "invoice_items"
  FOR EACH ROW WHEN (OLD."organization_id" IS DISTINCT FROM NEW."organization_id")
  EXECUTE FUNCTION "nexus_forbid_organization_id_change"();

CREATE TRIGGER "payments_organization_id_immutable"
  BEFORE UPDATE ON "payments"
  FOR EACH ROW WHEN (OLD."organization_id" IS DISTINCT FROM NEW."organization_id")
  EXECUTE FUNCTION "nexus_forbid_organization_id_change"();

CREATE TRIGGER "expense_categories_organization_id_immutable"
  BEFORE UPDATE ON "expense_categories"
  FOR EACH ROW WHEN (OLD."organization_id" IS DISTINCT FROM NEW."organization_id")
  EXECUTE FUNCTION "nexus_forbid_organization_id_change"();

CREATE TRIGGER "expenses_organization_id_immutable"
  BEFORE UPDATE ON "expenses"
  FOR EACH ROW WHEN (OLD."organization_id" IS DISTINCT FROM NEW."organization_id")
  EXECUTE FUNCTION "nexus_forbid_organization_id_change"();

-- ---------------------------------------------------------------------------
-- NX007: an issued invoice does not change.
--
-- Once an invoice has left DRAFT, the only columns that may differ are the
-- ones that describe what has happened to it since: status, amount_paid,
-- voided_at, void_reason (and updated_at). Its number, client, dates,
-- currency, figures, notes and client snapshot are fixed. It cannot go back
-- to DRAFT, cannot be deleted, and a void invoice cannot change at all.
-- A correction is a new invoice: void this one and issue another.
-- ---------------------------------------------------------------------------
CREATE FUNCTION "nexus_guard_issued_invoice"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD."status" <> 'DRAFT' THEN
      RAISE EXCEPTION 'invoice "%" has been issued and cannot be deleted', OLD."id" USING ERRCODE = 'NX007';
    END IF;
    RETURN OLD;
  END IF;

  IF OLD."status" = 'DRAFT' THEN
    RETURN NEW;
  END IF;

  IF OLD."status" = 'VOID' THEN
    RAISE EXCEPTION 'invoice "%" is void and cannot be changed', OLD."id" USING ERRCODE = 'NX007';
  END IF;
  IF NEW."status" = 'DRAFT' THEN
    RAISE EXCEPTION 'invoice "%" has been issued and cannot return to draft', OLD."id" USING ERRCODE = 'NX007';
  END IF;

  IF NEW."client_id" IS DISTINCT FROM OLD."client_id"
     OR NEW."number" IS DISTINCT FROM OLD."number"
     OR NEW."currency" IS DISTINCT FROM OLD."currency"
     OR NEW."issue_date" IS DISTINCT FROM OLD."issue_date"
     OR NEW."due_date" IS DISTINCT FROM OLD."due_date"
     OR NEW."subtotal" IS DISTINCT FROM OLD."subtotal"
     OR NEW."discount" IS DISTINCT FROM OLD."discount"
     OR NEW."tax_rate" IS DISTINCT FROM OLD."tax_rate"
     OR NEW."tax_amount" IS DISTINCT FROM OLD."tax_amount"
     OR NEW."total" IS DISTINCT FROM OLD."total"
     OR NEW."notes" IS DISTINCT FROM OLD."notes"
     OR NEW."client_name" IS DISTINCT FROM OLD."client_name"
     OR NEW."client_company" IS DISTINCT FROM OLD."client_company"
     OR NEW."client_email" IS DISTINCT FROM OLD."client_email"
     OR NEW."client_address" IS DISTINCT FROM OLD."client_address"
     OR NEW."created_by_member_id" IS DISTINCT FROM OLD."created_by_member_id"
     OR NEW."issued_at" IS DISTINCT FROM OLD."issued_at"
     OR NEW."created_at" IS DISTINCT FROM OLD."created_at" THEN
    RAISE EXCEPTION 'invoice "%" has been issued: its contents cannot be changed', OLD."id" USING ERRCODE = 'NX007';
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER "invoices_issued_immutable"
  BEFORE UPDATE OR DELETE ON "invoices"
  FOR EACH ROW EXECUTE FUNCTION "nexus_guard_issued_invoice"();

-- The lines of an issued invoice do not change either: none added, edited
-- or removed. The parent row is locked FOR SHARE while its status is read,
-- so a line cannot slip in while another transaction is issuing the invoice.
CREATE FUNCTION "nexus_guard_invoice_items"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  parent_id uuid;
  parent_status "invoice_status";
BEGIN
  IF TG_OP = 'DELETE' THEN
    parent_id := OLD."invoice_id";
  ELSE
    parent_id := NEW."invoice_id";
    IF TG_OP = 'UPDATE' AND NEW."invoice_id" IS DISTINCT FROM OLD."invoice_id" THEN
      RAISE EXCEPTION 'an invoice line cannot be moved to another invoice' USING ERRCODE = 'NX007';
    END IF;
  END IF;

  SELECT i."status" INTO parent_status FROM "invoices" i WHERE i."id" = parent_id FOR SHARE;
  IF FOUND AND parent_status <> 'DRAFT' THEN
    RAISE EXCEPTION 'invoice "%" has been issued: its lines cannot be changed', parent_id USING ERRCODE = 'NX007';
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER "invoice_items_issued_immutable"
  BEFORE INSERT OR UPDATE OR DELETE ON "invoice_items"
  FOR EACH ROW EXECUTE FUNCTION "nexus_guard_invoice_items"();

-- ---------------------------------------------------------------------------
-- NX008: a payment is history.
--
-- It cannot be deleted. The only change ever allowed is recording its
-- reversal, once: reversed_at, reversed_by_member_id and reversal_reason go
-- from NULL to values together (the CHECK above), and never change again.
-- ---------------------------------------------------------------------------
CREATE FUNCTION "nexus_guard_payment"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'payment "%" cannot be deleted; reverse it instead', OLD."id" USING ERRCODE = 'NX008';
  END IF;

  IF OLD."reversed_at" IS NOT NULL THEN
    RAISE EXCEPTION 'payment "%" has been reversed and cannot be changed', OLD."id" USING ERRCODE = 'NX008';
  END IF;

  IF NEW."invoice_id" IS DISTINCT FROM OLD."invoice_id"
     OR NEW."currency" IS DISTINCT FROM OLD."currency"
     OR NEW."amount" IS DISTINCT FROM OLD."amount"
     OR NEW."paid_on" IS DISTINCT FROM OLD."paid_on"
     OR NEW."method" IS DISTINCT FROM OLD."method"
     OR NEW."reference" IS DISTINCT FROM OLD."reference"
     OR NEW."notes" IS DISTINCT FROM OLD."notes"
     OR NEW."recorded_by_member_id" IS DISTINCT FROM OLD."recorded_by_member_id"
     OR NEW."created_at" IS DISTINCT FROM OLD."created_at" THEN
    RAISE EXCEPTION 'payment "%" cannot be edited; reverse it and record a new one', OLD."id" USING ERRCODE = 'NX008';
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER "payments_immutable"
  BEFORE UPDATE OR DELETE ON "payments"
  FOR EACH ROW EXECUTE FUNCTION "nexus_guard_payment"();

CREATE TRIGGER "payments_no_truncate"
  BEFORE TRUNCATE ON "payments"
  FOR EACH STATEMENT EXECUTE FUNCTION "nexus_forbid_mutation"();

-- ---------------------------------------------------------------------------
-- NX009: at COMMIT, an invoice agrees with its lines and its payments.
--
--   subtotal    = sum of its line totals
--   amount_paid = sum of its payments that have not been reversed
--
-- Together with the CHECKs above (total = subtotal - discount + tax, paid <=
-- total, status follows paid) this means: an invoice's total cannot be set
-- to something its lines do not justify, a payment cannot be recorded
-- without the invoice reflecting it, and an invoice cannot be overpaid, by
-- anyone, through any path.
--
-- Concurrency. The check locks the invoice row (FOR NO KEY UPDATE: the lock an
-- ordinary UPDATE takes, which does not collide with the key-share lock a
-- payment insert holds through its foreign key) before it sums, so
-- two transactions that each add a payment to the same invoice cannot both
-- pass by not seeing each other: the second waits for the first to commit,
-- then sums both payments, and fails if together they exceed what the
-- invoice says was paid.
--
-- Deferred, so that an invoice and its lines, or a payment and the updated
-- invoice, are written in one transaction and judged together.
-- ---------------------------------------------------------------------------
CREATE FUNCTION "nexus_assert_invoice_consistent"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  target uuid;
  stored_subtotal numeric;
  stored_paid numeric;
  line_sum numeric;
  paid_sum numeric;
BEGIN
  IF TG_TABLE_NAME = 'invoices' THEN
    target := NEW."id";
  ELSIF TG_OP = 'DELETE' THEN
    target := OLD."invoice_id";
  ELSE
    target := NEW."invoice_id";
  END IF;

  SELECT i."subtotal", i."amount_paid" INTO stored_subtotal, stored_paid
    FROM "invoices" i WHERE i."id" = target FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RETURN NULL; -- a draft deleted in this transaction
  END IF;

  SELECT COALESCE(sum(t."line_total"), 0) INTO line_sum FROM "invoice_items" t WHERE t."invoice_id" = target;
  IF line_sum <> stored_subtotal THEN
    RAISE EXCEPTION 'invoice "%": subtotal % does not equal the sum of its lines %', target, stored_subtotal, line_sum
      USING ERRCODE = 'NX009';
  END IF;

  SELECT COALESCE(sum(p."amount"), 0) INTO paid_sum
    FROM "payments" p WHERE p."invoice_id" = target AND p."reversed_at" IS NULL;
  IF paid_sum <> stored_paid THEN
    RAISE EXCEPTION 'invoice "%": amount paid % does not equal the sum of its payments %', target, stored_paid, paid_sum
      USING ERRCODE = 'NX009';
  END IF;
  RETURN NULL;
END
$$;

CREATE CONSTRAINT TRIGGER "invoices_consistent"
  AFTER INSERT OR UPDATE OF "subtotal", "amount_paid" ON "invoices"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION "nexus_assert_invoice_consistent"();

CREATE CONSTRAINT TRIGGER "invoice_items_consistent"
  AFTER INSERT OR UPDATE OR DELETE ON "invoice_items"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION "nexus_assert_invoice_consistent"();

CREATE CONSTRAINT TRIGGER "payments_consistent"
  AFTER INSERT OR UPDATE OF "reversed_at" ON "payments"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION "nexus_assert_invoice_consistent"();

-- ---------------------------------------------------------------------------
-- NX010: what an expense claims is fixed once it is submitted.
--
-- Only a draft can be deleted or have its contents edited. After submission
-- the title, details, vendor, receipt reference, amount, currency, category
-- and date cannot change: what is approved, and later paid, is what was
-- submitted. (A rejected expense is corrected by reopening it as a draft
-- first.) The submitter never changes, and a paid expense cannot change at
-- all.
-- ---------------------------------------------------------------------------
CREATE FUNCTION "nexus_guard_expense"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD."status" <> 'DRAFT' THEN
      RAISE EXCEPTION 'expense "%" has been submitted and cannot be deleted', OLD."id" USING ERRCODE = 'NX010';
    END IF;
    RETURN OLD;
  END IF;
  IF OLD."status" = 'PAID' THEN
    RAISE EXCEPTION 'expense "%" has been paid and cannot be changed', OLD."id" USING ERRCODE = 'NX010';
  END IF;
  IF NEW."submitted_by_member_id" IS DISTINCT FROM OLD."submitted_by_member_id" THEN
    RAISE EXCEPTION 'expense "%" cannot be given to another submitter', OLD."id" USING ERRCODE = 'NX010';
  END IF;
  IF OLD."status" <> 'DRAFT'
     AND (NEW."title" IS DISTINCT FROM OLD."title"
       OR NEW."description" IS DISTINCT FROM OLD."description"
       OR NEW."vendor" IS DISTINCT FROM OLD."vendor"
       OR NEW."receipt_reference" IS DISTINCT FROM OLD."receipt_reference"
       OR NEW."amount" IS DISTINCT FROM OLD."amount"
       OR NEW."currency" IS DISTINCT FROM OLD."currency"
       OR NEW."category_id" IS DISTINCT FROM OLD."category_id"
       OR NEW."expense_date" IS DISTINCT FROM OLD."expense_date"
       OR NEW."created_at" IS DISTINCT FROM OLD."created_at") THEN
    RAISE EXCEPTION 'expense "%" has been submitted: its contents cannot be changed', OLD."id" USING ERRCODE = 'NX010';
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER "expenses_paid_immutable"
  BEFORE UPDATE OR DELETE ON "expenses"
  FOR EACH ROW EXECUTE FUNCTION "nexus_guard_expense"();
