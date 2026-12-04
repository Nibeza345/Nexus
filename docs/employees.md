# Employees and departments

The employee directory is at `/<slug>/employees`, departments at
`/<slug>/departments`.

An **employee** is an organization membership: the same row the membership
services manage. The directory reads it and edits its **work profile**, which
is two fields on that row:

| Field | Notes |
| ----- | ----- |
| Job title | Optional, up to 120 characters |
| Department | Optional; one department of the same organization, not archived |

The work profile belongs to the membership, not to the user. Someone in two
organizations has two independent profiles, and neither organization can see
or change the other's. Nothing personal is stored: no address, date of
birth, identification number or phone number.

The directory shows name, email, role, job title, department, status and
date joined, and nothing from the authentication tables. It is searched by
name or email and filtered by department, role and status, sorted by name or
date joined, 25 per page, with all of that kept in the URL.

Search text is treated as text here and in every other search box (projects,
tasks, departments): SQL `LIKE` wildcards are escaped
([`searchTerm`](../src/server/db/like.ts)), so `%` finds a literal percent sign
rather than everyone. Filter values that are not recognised are ignored.

A **department** has a name, an optional description, an optional manager,
and the people assigned to it. Names are unique within an organization
ignoring case ("Finance" and "finance" are one department); two
organizations may each have one.

## Permissions

| Capability | Owner | Admin | Manager | Employee |
| ---------- | :---: | :---: | :-----: | :------: |
| View the employee directory and employee details | ✓ | ✓ | ✓ | ✓ |
| See suspended and removed members in it | ✓ | ✓ | | |
| Edit job title, assign department | ✓ | ✓ | | |
| View departments | ✓ | ✓ | ✓ | ✓ |
| Create, edit, archive, restore, delete a department | ✓ | ✓ | | |
| Choose a department's manager | ✓ | ✓ | | |
| Change roles, suspend, remove, invite | existing policy | existing policy | | |

- **One implementation of the membership lifecycle.** Roles, suspension,
  reactivation, removal and invitations stay on the Members page and in the
  membership services. The directory does not duplicate them: the profile
  form, its schema and its service have no role or status field at all.
- **An admin may edit anyone's work profile**, the owner's included. A job
  title or department confers nothing, so the role hierarchy that protects
  role changes does not apply here.
- **A department manager is information, not authority.** Any active member
  can be named manager of a department. It grants no permission: a manager
  who is an employee remains an employee everywhere. No check in the
  application reads it.

## Department lifecycle

- **Archive** takes a department out of use and keeps it. Everyone assigned
  to it (suspended people included) must be moved first; nobody is moved
  automatically. Its manager designation is cleared as part of archiving, in
  the same transaction, and recorded. An archived department accepts no
  assignment, no manager and no edit, and is not offered when assigning
  people.
- **Restore** brings it back, without a manager.
- **Delete** is possible only when nobody is assigned. The row is removed;
  the audit trail keeps every entry about it, and the deletion records its
  name so the history stays readable.

## When membership changes

| Event | Departments they manage | Their department and job title |
| ----- | ----------------------- | ------------------------------ |
| Suspended | Left without a manager | Kept |
| Reactivated | Not restored | As they were |
| Removed, or leaves | Left without a manager | Cleared |
| Invited back after removal | Nothing restored | Empty |

All of it happens in the same transaction as the membership change. Nobody
is appointed manager in place of someone who leaves: who manages a department
is a decision, not a default. This sits alongside the existing rules
(projects led are handed to the acting admin; a removed member is taken off
their projects) and leaves the last-owner protection unchanged.

## What the database guarantees

Independently of the application
([migration](../prisma/migrations/20261130213247_departments_and_work_profiles/migration.sql)):

- A member's department and a department's manager belong to the **same
  organization** (composite foreign keys, `RESTRICT`).
- Department names are unique per organization ignoring case (a unique index
  on `lower(name)`), not blank, and bounded; job titles are bounded.
- An archived department has no manager (a `CHECK`).
- **A department's manager is an active member** (`NX005`), and **nobody is
  assigned to an archived department** (`NX006`). Both span two tables, so
  they are deferred constraint triggers checked at commit. Each check locks
  the other table's row it depends on, so "name M manager" cannot race
  "suspend M", and "assign to D" cannot race "archive D": whichever commits
  second is refused. Being deferred, a manager can be suspended and their
  departments released, or a department emptied and archived, in one
  transaction in any order.
- A department with people assigned cannot be deleted, and a member who
  manages a department cannot be deleted.

## HTTP status

A department that does not exist or belongs to another organization, and an
employee who does not exist, belongs to another organization, or is hidden
from the viewer (suspended or removed, for managers and employees), all
answer a real **HTTP 404** from the same proxy gate as organizations and
projects, with identical responses. Signed-out visitors are sent to sign-in.

## Audit

`department.created`, `.updated`, `.manager_changed` (with the reason),
`.archived`, `.restored`, `.deleted`, and `employee.profile_updated`,
`employee.department_changed` are written in the same transaction as the
change. Entries hold ids, reasons and the names of changed fields. A
department's name is recorded when it is created or deleted; a job title
never is.

## Known limitations

See [Known limitations: Employees and departments](known-limitations.md#employees-and-departments).
