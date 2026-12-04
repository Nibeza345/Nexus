# Finance

Clients, invoices, payments recorded by hand, expenses with an approval step,
and an overview of the totals. It lives under `/[orgSlug]/finance`.

> **What this is not.** NEXUS does not integrate with banks, card processors,
> mobile-money providers or payment gateways. It moves no money and verifies
> none: a "payment" is a record that someone typed in. It is not accounting
> software: there is no ledger, no double-entry bookkeeping, no revenue
> recognition, no exchange rates, no payroll and no recurring billing. It
> makes no claim of compliance with any accounting standard, tax law or
> regulation, in Rwanda or anywhere else. A tax rate on an invoice is a number
> the user enters; NEXUS does not know, suggest or check tax rates.

| Page | Path |
| ---- | ---- |
| Financial overview | `/[orgSlug]/finance` |
| Clients; one client | `/finance/clients`, `/finance/clients/[clientId]` |
| Invoices; new; one invoice; edit a draft; print view | `/finance/invoices`, `/new`, `/[invoiceId]`, `/[invoiceId]/edit`, `/[invoiceId]/print` |
| Expenses; new; one expense | `/finance/expenses`, `/new`, `/[expenseId]` |
| Expense categories | `/finance/expenses/categories` |

Services are in [`src/server/finance/`](../src/server/finance); the rules that
depend on more than a role are in
[`src/server/rbac/finance.ts`](../src/server/rbac/finance.ts); forms and Server
Actions are in [`src/features/finance/`](../src/features/finance).

## Permissions

| | Owner | Admin | Manager | Employee |
| --- | :-: | :-: | :-: | :-: |
| See the overview, clients, invoices and payments | ✓ | ✓ | ✓ | – |
| Create and edit clients; archive and restore them | ✓ | ✓ | – | – |
| Create, edit, issue, void and delete (draft) invoices | ✓ | ✓ | – | – |
| Record and reverse payments | ✓ | ✓ | – | – |
| See every expense | ✓ | ✓ | ✓ | – |
| See, create, edit (draft) and submit one's own expenses | ✓ | ✓ | ✓ | ✓ |
| Approve or reject **another person's** expense | ✓ | ✓ | ✓ | – |
| Approve or reject **one's own** expense | – | – | – | – |
| Mark an approved expense paid | ✓ | ✓ | – | – |
| Manage expense categories | ✓ | ✓ | – | – |

Nobody reviews their own expense, whatever their role: the rule is in
`decideExpenseAction`, and again in a database `CHECK`. Being a department's
manager or a project's lead grants nothing here. Only the person an expense
belongs to can edit, submit, reopen or delete it; an owner cannot edit someone
else's draft.

Every write re-reads the actor's membership and role under the organization
lock and decides then. Buttons are shown or hidden as a convenience; a request
sent by hand gets the same answer the button would.

## Money

The strategy is in one file, [`money.ts`](../src/server/finance/money.ts):

- An amount is an integer number of **minor units** (cents) in a `bigint`.
  All arithmetic is integer arithmetic. JavaScript `number` is never used for
  money, in calculations or in formatting.
- The database stores amounts as `NUMERIC(16,2)` (Prisma `Decimal`), and
  quantities as `NUMERIC(12,3)`. Amounts cross the application boundary as
  decimal strings.
- **Currencies** are ISO 4217 codes from a fixed list of 18, each with its
  number of minor-unit digits: 2 for most, 0 for JPY, RWF and UGX. An amount
  with more decimals than its currency has is **rejected, never rounded**
  (`10.005 USD` and `10.5 RWF` are errors). Three-decimal currencies (BHD,
  KWD, …) are not supported. A new invoice or expense takes the organization's
  currency; if that is not on the list, the forms say so instead of guessing.
- **Rounding** happens in exactly two places, both half-up: a line total
  (quantity × unit price, because a quantity may have three decimals), and the
  tax amount (rate × taxable amount). Everything else is addition and
  subtraction.
- **Currencies are never mixed or converted.** A payment carries its invoice's
  currency, and the database makes any other currency impossible (below). The
  overview reports each currency separately.
- Amounts are always displayed with their code, as `USD 1,234.50`. A symbol
  such as `$` does not say which dollar.
- Limits: amounts up to 9,999,999,999.99; quantities up to 999,999,999.999;
  100 lines per invoice; tax rates from 0 to 100% with three decimals.

An invoice is calculated as: line total = round(quantity × unit price);
subtotal = Σ line totals; taxable = subtotal − discount (a fixed amount, at
most the subtotal); tax = round(taxable × rate), or nothing when no rate is
entered; total = taxable + tax.

**Totals are never read from a request.** The forms, the schemas and the
services have no input for a line total, subtotal, tax amount, total, amount
paid, status, number or currency. Issuing recalculates from the stored lines.

## Clients

A client has a name and, optionally, a company name, email, phone, billing
address and internal notes. Nothing is unique: two clients may share a name or
an email address. A client is **never deleted**; archiving hides them from
pickers and refuses new invoices (and issuing a draft made out to them), and
leaves every existing invoice untouched. The audit log records which fields
changed, never their contents.

## Invoices

```
DRAFT ──issue──▶ ISSUED ──payment──▶ PARTIALLY_PAID ──payment──▶ PAID
  │                 │                       ▲  │
delete             void                     └──┴── a reversal moves it back
```

- A **draft** can be edited and deleted freely. It has no number.
- **Issuing** assigns the number, copies the client's name, company, email and
  billing address onto the invoice, and fixes its contents. It needs at least
  one line, a total above zero, an issue date, a due date on or after it, and
  a client who is not archived. Later edits to the client do not reach it.
- An **issued invoice is immutable.** Its client, dates, lines, figures,
  currency, number and notes cannot change: the service refuses, and so does
  a database trigger. To correct one, **void it and issue a new one**.
- **Void** is allowed only while nothing is paid against the invoice; payments
  are reversed first, so the history shows what happened to the money before
  it shows the invoice withdrawn. Voiding needs a reason, is permanent, and
  keeps the number.
- `ISSUED`, `PARTIALLY_PAID` and `PAID` are never chosen: they follow from the
  amount paid, in the service and in a `CHECK`.
- **Overdue is not a status.** It is derived when an invoice is read: money is
  still owed and the due date is before today (UTC). Due today is not overdue.

**Numbers** look like `INV-2026-000001`: the year of the issue date and a
sequence that runs per organization and does **not** restart each year, so a
number is unique in its organization without the year. The organization row
holds the next sequence number; issuing takes it with a single atomic
`UPDATE … SET next = next + 1 … RETURNING`, inside the organization lock, so
two invoices issued at once get consecutive numbers. It is never computed
from `MAX()`. A unique index on (organization, number) is the backstop.
Drafts take no number, so deleting a draft leaves no gap; a void invoice keeps
its number and it is never reused. (A gap can only arise if PostgreSQL itself
fails between the increment and the commit, which rolls both back together,
so in practice it cannot.)

**Printing.** The print view is an ordinary page laid out for paper; "Print or
save as PDF" opens the browser's print dialog, and the application chrome is
hidden from the output. It shows the organization's name, the client as
snapshotted, number, dates, currency, lines, subtotal, discount, tax, total,
payments recorded and the balance. It shows **no payment instructions and no
bank details**, because NEXUS stores none. There is no server-side PDF
renderer and no export endpoint: the print view is protected exactly like the
invoice page, by the same checks.

## Payments

A payment is an amount, a date, a method (bank transfer, cash, card, mobile
money, cheque, other), and an optional reference and note, recorded against
an issued invoice by an owner or admin. It states what the organization says
it received. Nothing is checked against a bank.

- The amount must be positive and **at most the outstanding balance**. There
  is no overpayment and no credit.
- The currency is the invoice's; there is no input for another.
- The date cannot precede the issue date or lie in the future.
- Recording a payment and updating the invoice's balance and status happen in
  one transaction.
- A payment is **never edited or deleted**. One recorded by mistake is
  **reversed**, with a required reason: the row stays, marked with who
  reversed it, when and why; it stops counting, and the invoice's balance and
  status move back. A reversal cannot be undone; record the payment again if
  it was right. The database enforces all of this.
- Do not enter card or account numbers in the reference field. It is free
  text and is not treated as a secret.

## Expenses

```
DRAFT ──submit──▶ SUBMITTED ──approve──▶ APPROVED ──mark paid──▶ PAID
  ▲                   │
  └────reopen──── REJECTED ◀──reject (with a reason)
```

An expense has a title, amount, date, category and, optionally, a vendor,
details and a receipt reference. It belongs to whoever created it; there is
no input for a submitter or a reviewer.

- Only a **draft** can be edited or deleted, and only by its owner.
- A **rejected** expense carries the reviewer's reason. Its owner reopens it
  as a draft, corrects it and submits it again; the rejection stays in the
  audit log.
- **Paid** is final. "Paid" records that the organization says it has paid;
  NEXUS transfers nothing.
- Two reviewers acting at once are handled one after the other: the second is
  told it has already been reviewed. Nothing is overwritten.
- **Receipts cannot be attached.** There is no file storage in NEXUS yet, and
  none was improvised: the receipt reference is a text field for a receipt
  number or where the paper is kept.

**Categories** have a name unique per organization ignoring case. A category
is never deleted: archiving stops new expenses using it, and expenses already
filed under it keep it.

An expense someone may not see answers exactly like one that does not exist.

## The overview

Seven figures per currency, each a single grouped aggregate computed by the
database on every request. No rows are loaded and nothing is cached.

| Figure | What it adds up | Basis |
| ------ | --------------- | ----- |
| Invoiced | totals of invoices issued (void excluded) | issue date in the period |
| Payments recorded | payments entered by hand (reversed excluded) | payment date in the period |
| Outstanding on invoices | total − paid, on invoices not fully paid | as of now |
| Of which overdue | the same, where the due date has passed | as of now |
| Expenses approved, not yet paid | approved expenses | expense date in the period |
| Expenses marked paid | paid expenses | day marked paid, in the period |
| Expenses awaiting approval | submitted expenses | as of now |

The period defaults to the current calendar year to date and is chosen with
two dates in the URL; days are UTC. Each figure links to the records behind
it. "Invoiced" is not revenue, "payments recorded" is not a bank balance, and
approved expenses are never counted as paid: an expense is in exactly one of
those two figures.

## Concurrency

Every finance write runs inside `withOrganizationLock`, the same transaction
helper the rest of the application uses: it takes a row lock on the
organization, re-reads the actor, and only then runs. Writes to one
organization's financial records therefore happen **one after another**, in a
single lock order (organization first), which is why none of these can
interleave or deadlock:

| Race | Outcome |
| ---- | ------- |
| Two payments for the same balance | the second is checked against what the first left, and refused if it no longer fits |
| Two invoices issued at once | consecutive numbers |
| Two reviews of one expense | the second finds it already reviewed |
| Approval and an edit of the same expense | whichever is second sees the other's result and is refused |
| Void and a payment | one wins; the other finds the invoice void, or paid |
| Archiving a category and filing under it | filed first, or refused |
| Archiving a client and issuing their invoice | issued first, or refused |

The lock serializes writes within one organization; different organizations
do not wait for each other. The database does not rely on it: the constraints
below hold for any writer, and the tests exercise the same races with raw SQL
that never takes the lock.

## What the database guarantees

Independently of the application
([migration](../prisma/migrations/20261201100720_financial_management/migration.sql)):

- **Tenant isolation.** Every finance table has `organization_id` and the four
  tenant rules below. Invoice → client, item → invoice, payment → invoice,
  expense → category, and every member reference (creator, recorder,
  reverser, submitter, reviewer, payer) are composite foreign keys including
  the organization, all `ON DELETE RESTRICT`. A row cannot point into another
  organization, and nothing referenced by a financial record can be deleted.
- **One currency per invoice.** A payment references its invoice by
  (organization, invoice, **currency**), so a payment in another currency is
  a foreign-key violation.
- **Valid figures** (`CHECK`): currency is three capital letters; quantities
  are positive; prices, subtotals, discounts, tax and totals are not negative;
  the discount does not exceed the subtotal; total = subtotal − discount +
  tax; a tax amount needs a tax rate; `0 ≤ amount paid ≤ total`; payment and
  expense amounts are positive; the due date is not before the issue date.
- **Status follows the facts** (`CHECK`): a draft has no number, no issue
  timestamp and nothing paid; an issued invoice has a number in the
  `INV-YYYY-NNNNNN` form, dates, a client snapshot and a positive total;
  `ISSUED`, `PARTIALLY_PAID` and `PAID` match the amount paid; a void invoice
  has a reason and nothing paid. An expense's status matches its timestamps,
  reviewer and rejection reason in the same way.
- **Numbers are unique** per organization (unique index).
- **Nobody reviews their own expense** (`CHECK`: reviewer ≠ submitter).
- **Issued invoices are immutable** (`NX007`): once an invoice is not a draft,
  a trigger refuses changes to anything but its payment state and its
  voiding, refuses deleting it, and refuses adding, changing or removing its
  lines.
- **Payments are immutable** (`NX008`): a payment cannot be deleted or
  truncated, and the only update allowed is marking it reversed, once.
- **An invoice agrees with its rows** (`NX009`): at commit, a deferred trigger
  locks the invoice and checks that its subtotal equals the sum of its lines
  and its amount paid equals the sum of its payments that are not reversed.
  A payment inserted without updating the invoice, or the reverse, cannot
  commit.
- **A submitted expense's contents are fixed** (`NX010`): once it has left
  draft, its title, details, vendor, receipt reference, amount, currency,
  category and date cannot change, so what is approved and paid is what was
  filed. Only a draft can be deleted, the submitter never changes, and a paid
  expense cannot change at all.
- Category names are unique per organization ignoring case; names and free
  text are bounded and not blank.

## HTTP status

A client, invoice (including its edit and print views) or expense that does
not exist, belongs to another organization, or that the viewer's role may not
see answers a real **HTTP 404** from the proxy gate, the same response as any
other missing page; for an employee that covers every client and invoice and
everyone else's expenses. A forged Server Action aimed at such a record is
answered 404 before anything runs. List pages that a role may not use
(`/finance`, `/finance/invoices`, `/finance/clients` for an employee) answer
200 with an explanation and none of the data. Signed-out visitors are sent to
sign-in. A suspended or removed member loses all of it, their own expenses
included.

## Audit

Written in the same transaction as the change: `client.created`, `.updated`,
`.archived`, `.restored`; `invoice.created`, `.updated`, `.deleted`,
`.issued`, `.voided`; `payment.recorded`, `.reversed`; `expense.created`,
`.updated`, `.deleted`, `.submitted`, `.reopened`, `.approved`, `.rejected`,
`.paid`; `expense_category.created`, `.updated`, `.archived`, `.restored`.

Entries hold ids, currency codes, amounts, invoice numbers, payment methods
and the names of changed fields. They never hold notes, reasons (for a void,
a reversal or a rejection), payment references, descriptions, or a client's
name, email, phone or address: each action's metadata schema is strict and
has no such key.

## Known limitations

See [Known limitations: Finance](known-limitations.md#finance).
