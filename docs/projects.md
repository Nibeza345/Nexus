# Projects and tasks

Each organization manages its own projects, and tasks inside them, at
`/<slug>/projects` and `/<slug>/tasks` ("My tasks").

**Projects** have a name, description, status (`Planned`, `Active`,
`On hold`, `Completed`), a start date, an optional due date, a lead, and
members. **Tasks** have a title, description, status (`To do`,
`In progress`, `In review`, `Done`, `Cancelled`), priority (`Low`, `Medium`,
`High`, `Urgent`), an optional due date, an optional assignee, and their
creator. Both record when they were created and last updated.

## Permissions

Access depends on the organization role and on the person's relation to the
project (its lead, a member of it, or neither), both read from the database
when the decision is made. The rules are one pure module,
[`src/server/rbac/projects.ts`](../src/server/rbac/projects.ts).

| Capability | Owner | Admin | Manager | Employee |
| ---------- | :---: | :---: | ------- | -------- |
| See a project and its tasks | all | all | those they lead or are on | those they are on |
| Create a project | ✓ | ✓ | ✓, as its lead | |
| Edit details and status | ✓ | ✓ | if lead | |
| Change the lead | ✓ | ✓ | | |
| Add and remove project members | ✓ | ✓ | if lead | |
| Archive and restore | ✓ | ✓ | | |
| Create, edit, assign and cancel tasks | ✓ | ✓ | if on the project | |
| Change a task's status | ✓ | ✓ | if on the project | their own assigned tasks, not to or from `Cancelled` |

Rules on top of the table:

- A project the viewer may not see is **not found**, exactly like one that
  does not exist or belongs to another organization. The same holds for
  tasks, which are only reachable through their project. This is a real
  **HTTP 404**: the proxy's gate checks the project (and task) named in the
  path before rendering, with the same function the services use, so the
  status, body and headers are the same in every one of these cases.
  Signed-out visitors are sent to sign-in whatever the path names.
- The lead must be an active manager, admin or owner, and is always on the
  project. They cannot be removed from it until another lead is chosen. That
  the lead is on the project and is an active member is enforced by the
  database as well (see [The project lead invariant](#the-project-lead-invariant)).
- **When a lead stops being active.** Suspending or removing a member who
  leads projects hands those projects, in the same transaction, to the owner
  or admin doing it, who can then choose a permanent lead. Suspension stays
  immediate. A lead cannot *leave* the organization until someone else leads
  their projects.
- **Project membership does not outlive organization membership.** Someone
  removed from the organization, or who leaves it, is taken off every
  project and their tasks become unassigned. If they are invited back later
  they start with no projects. Suspension is temporary and changes nothing:
  reactivating someone puts them back where they were.
- A task can only be assigned to an active person on its project.
- An **archived** project is read-only for everyone until an owner or admin
  restores it, and its tasks leave "My tasks".
- Consistent with the rest of the model: owners and admins administer
  everything in the organization; managers act inside projects they belong
  to; employees act on work assigned to them. Roles are re-read under the
  organization lock for every change, as for members and invitations.

## Nothing is deleted

- Projects are **archived**, not deleted: hidden from the default list,
  read-only, fully restorable.
- Tasks are **cancelled**, not deleted.
- Taking someone off a project unassigns their tasks in that project (and
  only that one) in the same transaction, and records how many. The tasks
  stay.
- Every foreign key is `RESTRICT`: no delete cascades into projects, project
  members or tasks.

## What the database guarantees

Independently of the application (migrations
[projects_and_tasks](../prisma/migrations/20261130144523_projects_and_tasks/migration.sql)
and
[project_lead_invariant](../prisma/migrations/20261130200456_project_lead_invariant/migration.sql)):

- A project's lead and creator, a project member, and a task's creator are
  members of the **same organization** (composite foreign keys).
- A task's project is in the same organization, and its **assignee is on
  that project**: the assignee is a foreign key into the project's own member
  list, so "assigned to someone outside the project" cannot be stored.
- A project member with assigned tasks cannot be removed until they are
  unassigned; a project with members or tasks cannot be deleted.
- Names and titles are not blank; a project is not due before it starts;
  `completed_at` is set exactly when a task is `Done`.
- `organization_id` is immutable on all three tables.

### The project lead invariant

*For every project, at commit: the lead is one of the project's own members,
and an `ACTIVE` member of the organization.* Whoever writes to the database.

- **The lead is on the project.** A composite foreign key from
  `projects (organization_id, id, lead_member_id)` to the project's own member
  list. It is declarative, so PostgreSQL handles concurrent changes itself,
  and it carries `organization_id`, so a lead from another organization
  cannot match. It also stops the current lead being taken off the project.
- **Deferred.** A project needs its lead's membership and a membership needs
  its project, so the key is `DEFERRABLE INITIALLY DEFERRED`: both rows are
  written in one transaction and checked at commit. For the same reason a
  lead can be replaced, and the old lead taken off the project, in one
  transaction, in any order. (PostgreSQL cannot defer `ON DELETE RESTRICT`,
  so this one key is `NO ACTION`: the delete is still refused, at commit. The
  schema contract allow-lists it by name; every other key must be `RESTRICT`.)
- **The lead is active.** This depends on another table's status column, so
  it is a deferred constraint trigger on both tables (SQLSTATE `NX004`): a
  project cannot be given a suspended or removed lead, and a member who leads
  a project cannot be suspended or removed unless the project is handed on in
  the same transaction.
- **Safe under concurrency.** Making M a lead and suspending M at the same
  moment could each pass a check that looked only at its own side. The
  project-side check therefore takes a share lock on M's membership row,
  which a status change cannot hold at the same time: whichever commits
  second sees the other and is refused (or, under `REPEATABLE READ`, fails
  with a serialization error). The tests build both orders of that race.

The migration is additive. Its only possible data change is to add a missing
membership row for a lead who was not on their own project; if any project
were led by an inactive member it would stop and say so rather than choose a
replacement.

## Audit

`project.created`, `.updated`, `.lead_changed`, `.archived`, `.restored`,
`.member_added`, `.member_removed`, and `task.created`, `.updated`,
`.assigned`, `.status_changed` are written in the same transaction as the
change. Entries hold ids, enum values and the names of changed fields: never
a project name, a task title or a description.

## Known limitations

See [Known limitations: Projects and tasks](known-limitations.md#projects-and-tasks).
