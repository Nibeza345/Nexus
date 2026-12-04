# Notifications and activity

Two different things that are easy to confuse, kept apart on purpose:

- A **notification** is a personal message to one member, about one record,
  when something happens to it that concerns them. It is theirs alone, it can
  be read and it is eventually deleted.
- The **activity timeline** is the organization's audit trail, read: who did
  what, and when. It is permanent and nobody can edit it.

Most events appear in the timeline and notify nobody. No event notifies
everybody.

| Page | Path |
| ---- | ---- |
| The signed-in member's notifications, and their preferences | `/[orgSlug]/notifications` |
| The activity timeline | `/[orgSlug]/activity` |

The bell in the header shows the member's unread count in the current
organization and links to their notifications. Activity is a tab in the
organization navigation. Services are in
[`src/server/notifications/`](../src/server/notifications) and
[`src/server/activity/`](../src/server/activity).

> **Delivery.** Notifications are shown inside NEXUS only. Nothing is sent by
> email, SMS or push, and nothing is real-time: the bell is counted when a
> page is rendered, and again on every navigation and after every action.
> There is no polling, no WebSocket and no background job.

## What notifies whom

| Event | Who is told | Category |
| ----- | ----------- | -------- |
| Added to a project | the member who was added | Projects and tasks |
| A project's status changes | the project's members | Projects and tasks |
| A task is assigned | the new assignee | Projects and tasks |
| A task's status is changed by someone else | its assignee | Projects and tasks |
| An expense is submitted | members who may review expenses | Expenses |
| An expense is approved, rejected or marked paid | the member who filed it | Expenses |
| A payment is recorded or reversed on an invoice | the member who created the invoice | Invoice payments |
| An invitation is accepted | the member who sent it | Your membership |
| A member's role changes, or ownership is transferred to them | that member | Your membership |

Rules that apply to every row, decided in one function
([`notify`](../src/server/notifications/notify.ts)) from the database as it is
at that moment, not by the caller:

- **Never the person who did it.** The database refuses it as well.
- **Only active members** of the organization. A suspended or removed member,
  or an id from another organization, is told nothing.
- **Only if their role, now, may see the record.** A payment notice needs
  `finance:view`, a request to review needs `expenses:review`, news of an
  invitation needs `invitations:manage`. Someone who created an invoice and
  was later demoted gets no further financial notices.
- **Not if they switched the category off** (except "Your membership").
- At most 100 people per event.

Not implemented, deliberately: **"task overdue"** (nothing in NEXUS runs on a
schedule, so there is no moment at which a task becomes overdue to notify
about; overdue work is on the task pages and in analytics), and **"you were
invited"** (an invitee is not a member yet; they receive an email).

## How a notification behaves

- **Committed with the change.** A notification is written inside the same
  transaction as the change it reports, right after the audit entry. Both
  commit or neither does; there is no queue and no second step that could
  fail on its own. Because it runs inside a business transaction it is
  written not to fail for reasons of its own: long names are shortened to fit
  rather than rejected.
- **No duplicates.** There is at most one *unread* notification per recipient,
  kind and record, enforced by a partial unique index that the insert
  conflicts on. A repeated or retried event, or two concurrent requests,
  refresh that one notification with the latest text instead of adding more.
  A task moved four times shows one message saying where it is now. Once it
  has been read, the next event creates a new one.
- **Its own text.** Title and body are stored when it is created, so it reads
  the same later whatever the record is renamed to. Metadata is a closed
  shape per kind (ids needed for a link); a rejection's reason, a payment
  reference and an invitee's address are never copied into a notification.
- **Access is checked again when it is shown.** If the recipient can no
  longer open the record (removed from the project, demoted, the record
  gone), the stored text is not shown at all: a neutral sentence takes its
  place and there is no link. Access regained, it reads as before.
- **Read state.** Marking read, marking all read and opening (which marks
  read and goes to the record) act on the caller's own notifications only.
  Once read, a notification is fixed.
- **Retention.** Notifications and preferences are **deleted when a
  membership ends** (removal or leaving). A membership row is reused if the
  person is invited back, so they return to an empty inbox and default
  preferences, not to the messages of a membership that was over. A
  suspended member cannot reach the organization at all; if reactivated, they
  find their notifications as they left them, each still subject to the
  access check above. Otherwise notifications are kept; there is no
  expiry yet.

## Preferences

Each member chooses, **per organization**, whether to receive each of three
categories: projects and tasks, expenses, invoice payments. The default is
on. The choice is enforced when a notification is created, so switching a
category off stops new ones; nothing already delivered is removed and
nothing is delivered retroactively when it is switched back on. The fourth
category, "Your membership" (role changes, accepted invitations), cannot be
switched off: the form has no field for it and the database refuses a row
that disables it. There are no email or other delivery preferences because
there is no other delivery.

## Who may see what in the activity timeline

An entry is shown only to someone who could already see the record it is
about. The rule is part of the query, for the count as well as the page, so
nothing about a hidden entry leaks through a total, a page number, a filter
or a search.

| Entries about | Owner | Admin | Manager | Employee |
| --- | :-: | :-: | :-: | :-: |
| The organization, members, invitations, work profiles, departments | ✓ | ✓ | – | – |
| Projects and their tasks | all | all | projects they are on | projects they are on |
| Clients, invoices, payments, expense categories | ✓ | ✓ | ✓ | – |
| Expenses | all | all | all | their own |

- Owners and admins hold `activity:view_all`. For everyone else the timeline
  is explicitly their own view, and the page says so.
- Project and task entries follow the project list's visibility filter.
  Finance entries follow `finance:view`; expense entries follow
  `expenses:view_all`, otherwise the viewer's own.
- Administration entries are for owners and admins only: they are about
  people, including suspended and removed ones a manager cannot see. Being a
  department's manager does not show its entries.
- Seeing an entry grants nothing. A link to the record appears only where the
  viewer may open it, and the record's page decides again.

**Notifications** have a simpler rule: each member sees their own, and nobody
sees anyone else's, whatever their role. An owner cannot read or mark a
member's notifications. A notification id that belongs to someone else, or to
another organization, is "not found", exactly like one that does not exist.

## Reading the timeline

Filters: category, what the entry is about, who did it, a date range (whole
UTC days) and search. They live in the URL and are validated on the server;
values outside the closed lists are ignored. Lists are paginated, 25 entries
a page, newest first.

**Historical accuracy.** A sentence is built only from what the entry itself
recorded when the event happened: the action and its metadata (statuses,
roles, amounts, invoice numbers, names of changed fields). The audit trail
deliberately does not record project names, task titles, client names or
expense titles, so a sentence says "Created a task (high priority)", never
"Created 'Fix login'". Separately, and labelled "now called", the page shows
what the record is called today, as a link if the viewer may open it.
Renaming a project changes that label and nothing else. The few names the
trail does record (a department's, an expense category's, the
organization's) are quoted as they were then.

**People.** An actor, or a person an entry refers to, is named only if the
viewer may see them in the directory now: active members for everyone,
anyone for owners and admins. Otherwise the entry says "a former member". A
manager cannot filter by, or search for, someone they cannot see. Reading
history restores nothing about a removed person.

**Search** matches the kind of event ("approved", "invoice"), the names and
numbers the entry recorded (a department's name, an invoice number), and the
name of an actor the viewer may see. It does not search record names the
trail does not hold. `%` and `_` are literal characters.

**Immutable.** The timeline module only reads: it exports no function that
writes. The table rejects `UPDATE`, `DELETE` and `TRUNCATE` (see
[Database](database.md)).

## What the database guarantees

Independently of the application
([migration](../prisma/migrations/20261201175834_notifications/migration.sql)):

- Notifications and preferences are tenant-owned tables like the others:
  composite foreign keys including the organization for recipient, actor and
  member, all `ON DELETE RESTRICT`; `organization_id` immutable. A
  notification cannot be addressed to a member of another organization.
- **Nobody is notified of their own action** (`CHECK`: actor ≠ recipient).
- **One unread notification per recipient, kind and record** (partial unique
  index). It is also the index behind the unread count.
- **A notification stays the notification it was** (`NX011`): its recipient,
  kind and record never change, and once read nothing about it changes; it
  cannot be marked unread or reworded. While unread its text may be
  refreshed, which is how a repeated event is folded into it.
- Titles are not blank and bounded, bodies bounded, and the record is one of
  the kinds the application notifies about; a read time is not before the
  creation time (both are stamped by the database clock).
- **"Your membership" cannot be switched off** (`CHECK`), and a member has at
  most one choice per category.
- Deleting a notification is allowed: notifications are personal, not an
  audit record. Deleting a member who has notifications is not.

## Known limitations

See [Known limitations: Notifications and activity](known-limitations.md#notifications-and-activity).
