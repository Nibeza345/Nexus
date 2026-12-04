# Analytics

Figures, charts and CSV exports computed from the organization's own records
on every request. Nothing is stored for analytics: there are no summary
tables, no background jobs and no cache, so a figure can never be staler than
the page load, and can never outlive a change in who may see it.

| Page | Path |
| ---- | ---- |
| Overview | `/[orgSlug]/analytics` |
| Projects | `/analytics/projects` |
| Tasks; the task report behind the figures | `/analytics/tasks`, `/analytics/tasks/report` |
| Workforce | `/analytics/workforce` |
| Finance (or "My expenses") | `/analytics/finance` |
| CSV exports | `/analytics/export/projects`, `/tasks`, `/workforce`, `/finance` |

Services are in [`src/server/analytics/`](../src/server/analytics); pages,
charts and shared pieces in [`src/features/analytics/`](../src/features/analytics)
and `src/app/[orgSlug]/analytics/`. Charts are drawn with Recharts.

## Who sees what

Analytics has no rules of its own. Each section is derived from the rule that
already governs the records it counts
([`access.ts`](../src/server/analytics/access.ts)), so **an aggregate never
includes a record its viewer could not open**.

| | Owner | Admin | Manager | Employee |
| --- | :-: | :-: | :-: | :-: |
| Projects and their tasks | all | all | led or a member of | a member of |
| Workload by assignee | everyone | everyone | everyone on those projects | own row only |
| Workforce section (active members) | ✓ | ✓ | ✓ | – |
| Suspended count; who joined and was removed | ✓ | ✓ | – | – |
| Invoices, payments, balances | ✓ | ✓ | ✓ | – |
| Expenses | all | all | all | own only |
| Export projects, tasks | ✓ | ✓ | ✓ (own scope) | ✓ (own scope) |
| Export workforce, finance | ✓ | ✓ | ✓ | – |

- Projects and tasks use `visibleProjects`, the filter the project list
  uses. A manager's or employee's figures are explicitly **their own view**,
  and the page says so.
- An employee can read the employee directory, but the analytics pages do not
  turn that into organization-wide intelligence: they get no workforce
  section, and workload shows only themselves. Asking the task report for
  another person's tasks narrows to their own.
- A manager cannot open suspended or removed members, so those figures are
  absent for them: shown as "Not available", never as zero.
- An employee gets expense figures for the expenses they filed, as on the
  expense list, and nothing about invoices.
- Being a department's manager or a project's lead adds nothing beyond what
  it already adds for the records.

Enforcement is in the services and the queries, not in what the page chooses
to render: a section the viewer may not have is not computed. The workforce
service and the workforce and finance exports refuse outright. Pages and
exports of an organization answer a real **404** to non-members, suspended and
removed members, and send signed-out visitors to sign-in, through the same
proxy gate as everything else; an export the viewer's role may not have, and
one that does not exist, are both 404. There are no Server Actions in this
module: it only reads.

## The period

One period applies to a whole page: last 7, 30 (the default) or 90 days, this
year, all time, or a custom range. It lives in the URL (`?range=7d`,
`?range=custom&from=…&to=…`), is carried between sections, and is resolved on
the server by one function
([`range.ts`](../src/server/analytics/range.ts)) that every figure, chart, link
and export uses.

- A period is a pair of **UTC calendar days, both inclusive**, the same
  convention as the finance module. A timestamp belongs to the UTC day it
  falls on.
- Anything invalid is normalised, not trusted: an unknown preset or an
  impossible date falls back to the default; a reversed range is put the
  right way round; a range over ten years is cut at the start.
- **Comparisons** are with the period of equal length immediately before.
  "All time" has none. They are computed with integers
  ([`compare.ts`](../src/server/analytics/compare.ts)). When the previous figure
  is zero there is no percentage: the change is reported as "new", not as
  100% or infinity; two zeros are "nothing in either period".
- Comparisons are neutral in colour, with an icon and words: whether "up" is
  good depends on the figure.
- Figures marked "as of today" do not depend on the period, and have no
  comparison: NEXUS keeps no history of past states to compare with.
- Charts over time use daily points up to a month, weekly up to half a year
  (weeks start on Monday) and monthly beyond, with at most 120 points; a
  period with nothing in it is drawn as zero, not left out.

## Definitions

Archived projects and their tasks are left out everywhere, as the project
list leaves them out.

| Figure | Definition | Counted by |
| ------ | ---------- | ---------- |
| Active / completed projects | the project's own status | as of today |
| Overdue projects | due date before today and not completed | as of today |
| Projects created | | creation time |
| Project progress | tasks done ÷ tasks not cancelled; none for a project without tasks | as of today |
| Open tasks | to do, in progress or in review | as of today |
| Overdue tasks | open and due before today (due today is not overdue) | as of today |
| Tasks created | | creation time |
| Tasks completed | tasks now done | completion time |
| Completion rate | done ÷ (all − cancelled) | as of today |
| Overdue rate | overdue ÷ open | as of today |
| Workload | open tasks per assignee, and how many are overdue | as of today |
| Active employees, by department, by role | active members | as of today |
| People joined / removed | | join time / removal time (and still removed) |
| Invoiced | issued invoices that are not void; never drafts | issue date |
| Payments recorded | payments entered by hand; reversed ones never count | payment date |
| Outstanding, overdue | total − paid on invoices not fully paid | as of today |
| Expenses submitted | everything that has left draft | submission time |
| Expenses approved | approved or since paid; never rejected | review time |
| Expenses paid | marked paid | time marked paid |

A project's status is never inferred from its tasks, nor progress from its
status. Cancelled tasks are neither completed work nor counted against the
completion rate. A task that was done and reopened no longer counts as
completed: the database keeps a completion time only while a task is done.

Not reported, because the data cannot support it honestly: **projects
completed over time** (a project records its status, not when it was
completed), **projects by department** (a project does not belong to one),
and **suspensions over time** (a suspension has no timestamp).

## Money

Financial analytics reuse the finance module's arithmetic and rules. Sums are
computed by PostgreSQL on `NUMERIC` columns and handled as integer minor
units. **Currencies are never added together, compared with each other or
converted**: every figure, comparison, chart and export row is per currency,
and a period with records in three currencies shows three independent sets.
Amounts always carry their currency code. The only floating-point numbers
are the positions of marks inside a chart; every amount that is read,
compared or exported is the exact decimal. "Invoiced" is not revenue and
"payments recorded" is not a bank balance.

## Drill-down

Every figure that can be listed links to the records behind it, and each
chart's rows link the same way (the bars are clickable; the table beside
every chart has the same links for keyboard and screen-reader users).

- Task figures open the **task report**, which is filtered by the same query
  the figure was computed with, and keeps the period.
- Project statuses open the project list filtered by that status.
- Workforce figures open the employee directory filtered by role, department
  or status, or the department list.
- Financial figures open the finance lists (outstanding, overdue, by status).

The project, employee and finance lists do not filter by date or currency, so
those links carry the status or view but not the period.

## Exports

Each export is a `GET` link that streams CSV for the selected period and
filters. They use the same service functions, scope and filters as the
screen, so a file contains what the page lists and nothing else.

- **Formula injection.** Any text cell whose first non-space character is
  `=`, `+`, `-` or `@`, or that starts with a tab or carriage return, is
  prefixed with an apostrophe so a spreadsheet reads it as text
  ([`csv.ts`](../src/server/analytics/csv.ts)). Figures the application itself
  produces are exempt, so numbers stay numbers.
- **CSV syntax.** RFC 4180 quoting; a UTF-8 byte-order mark; CRLF line ends.
- **Bounded.** Rows are read and written in batches (500 tasks, 200
  projects), never as a whole table, and an export stops at 10,000 rows; the
  report page says when a list exceeds that.
- **No ids, no hidden fields.** Tasks: title, project, status, priority,
  assignee, dates. Projects: name, status, lead, dates, progress. Workforce:
  department and headcount only, naming nobody. Finance: one row per currency
  and period bucket, with the currency in its own column and exact amounts.
- The file name is built from the report's fixed name and the resolved dates;
  nothing a user typed reaches a response header. Responses are
  `Cache-Control: private, no-store`.

There is no PDF export.

## Charts and accessibility

Two chart forms: horizontal bars for a distribution (one series, one colour,
categories named on the axis) and lines over time (at most three series, each
with its own dash pattern as well as its colour, and a legend). The series
colours are a palette checked for colour-vision deficiency and contrast in
both themes. Every chart has an accessible label and the same data as a real
table beside it; an empty period is a sentence, not a blank chart. If a
section's figures cannot be computed, the page says so instead of showing
zeros.

## Performance

- Counts and sums are database aggregates (`GROUP BY` through Prisma, or one
  parameterised SQL statement per time series). No table is loaded to be
  counted in JavaScript.
- Every statement filters by organization, and by project visibility, in the
  database. The few statements written in SQL take the organization id and
  the list of visible project ids as bound parameters; that list comes from
  the same `visibleProjects` filter (owners and admins need none).
- Lists are paginated (25 rows), charts are capped (120 points; the 10 to 12
  largest categories), and each section is computed once
  per request and only if the viewer may have it.
- **No new indexes and no migration.** The existing indexes on
  `(organization_id, …)` cover these queries at the sizes NEXUS targets. If
  an organization grows to where the time-series queries are slow, the first
  step would be indexes on `tasks (organization_id, completed_at)` and
  `tasks (organization_id, created_at)`, added after looking at a real query
  plan. The 1.0.0 review measured these queries on an organization far
  larger than that and found no index was needed yet: see
  [Database: Performance review](database.md#performance-review).

## Known limitations

See [Known limitations: Analytics](known-limitations.md#analytics).
