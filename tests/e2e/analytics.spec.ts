import type { Page } from "@playwright/test";

import { addMember, seedProject, seedProjectMember, seedTask, sql } from "./support/database";
import { expect, registerAndVerify, test } from "./support/fixtures";
import { createOrganization, newUser, NOT_FOUND, type Visitor } from "./support/organizations";

/**
 * Analytics in the browser, against the production build: the figures for
 * real records, the period filter and its URL, the links from a figure to the
 * records behind it, the CSV exports, and what each role can and cannot reach.
 *
 * Assertions read the figures and the data tables that accompany every chart,
 * not the chart library's markup.
 */

const FORMULA_TITLE = '=HYPERLINK("http://evil.test","Click me")';
const LEAK = /prisma|P20\d\d|SELECT |organization_members|NX0\d\d/;

const closeAll = async (...visitors: Visitor[]) => {
  for (const visitor of visitors) await visitor.context.close();
};
const shown = (page: Page, testId: string) => page.getByTestId(testId).filter({ visible: true });
const kpi = (page: Page, name: string) => shown(page, `kpi-${name}-value`);
const status = async (visitor: { page: Page }, path: string) => (await visitor.page.request.get(path, { maxRedirects: 0 })).status();
const csvLines = (body: string) => body.replace(/^﻿/, "").trimEnd().split("\r\n");

/**
 * Two live projects and one archived, with tasks whose ages are well inside
 * or well outside each period, so the day the suite runs does not matter:
 * 2 days ago is inside the last 7 days; 20 days ago is outside them and
 * inside the last 30; 45 days ago is in the 30 days before those.
 */
async function seedWork(slug: string, ownerEmail: string, others: { manager?: string; employee?: string } = {}) {
  const alpha = await seedProject(slug, ownerEmail, "Alpha", { dueInDays: -10, createdDaysAgo: 20 });
  const beta = await seedProject(slug, others.manager ?? ownerEmail, "Beta", { status: "COMPLETED", createdDaysAgo: 45 });
  const archived = await seedProject(slug, ownerEmail, "Archived project", { createdDaysAgo: 2 });
  await sql(`UPDATE projects SET archived_at = now() WHERE id = $1`, [archived]);
  if (others.manager) await seedProjectMember(alpha, others.manager);
  if (others.employee) await seedProjectMember(alpha, others.employee);

  await seedTask(alpha, FORMULA_TITLE, { priority: "HIGH", dueInDays: -3, createdDaysAgo: 2, assigneeEmail: others.employee });
  await seedTask(alpha, "Write the brief", { status: "IN_PROGRESS", priority: "URGENT", dueInDays: 5, createdDaysAgo: 2, assigneeEmail: others.manager });
  await seedTask(alpha, "Done this week", { status: "DONE", createdDaysAgo: 20, completedDaysAgo: 2, assigneeEmail: others.employee });
  await seedTask(alpha, "Done earlier this month", { status: "DONE", createdDaysAgo: 45, completedDaysAgo: 20 });
  await seedTask(alpha, "Done the month before", { status: "DONE", createdDaysAgo: 50, completedDaysAgo: 45 });
  await seedTask(alpha, "Cancelled idea", { status: "CANCELLED", createdDaysAgo: 20, dueInDays: -30 });
  await seedTask(beta, "Beta wrap-up", { status: "DONE", createdDaysAgo: 45, completedDaysAgo: 45 });
  await seedTask(beta, "Beta leftover", { dueInDays: -1, createdDaysAgo: 20 });
  await seedTask(archived, "In the archived project", { dueInDays: -50, createdDaysAgo: 2 });
  return { alpha, beta, archived };
}

test.describe("the analytics dashboard", () => {
  test("an owner sees figures computed from the records, and the period filter drives all of them through the URL", async ({ page }) => {
    test.slow();
    const { email } = await registerAndVerify(page);
    const slug = await createOrganization(page, "Insight Works");
    const { alpha } = await seedWork(slug, email);
    const base = `/${slug}/analytics`;

    // Reached from the organization navigation.
    await page.goto(`/${slug}`);
    await page.getByRole("navigation", { name: "Organization" }).getByRole("link", { name: "Analytics" }).click();
    await expect(page).toHaveURL(new RegExp(`${base}$`));
    await expect(page.getByRole("heading", { level: 1, name: "Analytics" })).toBeVisible();
    await expect(page.getByRole("navigation", { name: "Organization" }).getByRole("link", { name: "Analytics" })).toHaveAttribute("aria-current", "page");
    await expect(shown(page, "analytics-scope")).toContainText("Figures for Insight Works");

    // The default period is the last 30 days. As-of-today figures first.
    await expect(shown(page, "range-summary")).toContainText("Compared with the 30 days before it");
    await expect(kpi(page, "active-projects")).toHaveText("1");
    await expect(kpi(page, "completed-projects")).toHaveText("1");
    await expect(kpi(page, "open-tasks")).toHaveText("3");
    await expect(kpi(page, "overdue-tasks")).toHaveText("2");
    // 4 done of 7 that are not cancelled; the archived project's task is in none of this.
    await expect(kpi(page, "completion-rate")).toHaveText("57.1%");
    // Flows for the last 30 days, each against the 30 days before.
    await expect(kpi(page, "completed-tasks")).toHaveText("2");
    // Two were completed in the 30 days before as well: the same, which is said in words rather than as "0%".
    await expect(shown(page, "kpi-completed-tasks").getByTestId("kpi-comparison")).toContainText("No change");
    await expect(kpi(page, "created-tasks")).toHaveText("5");
    await expect(shown(page, "kpi-created-tasks").getByTestId("kpi-comparison")).toContainText("Up 66.7%");
    await expect(kpi(page, "created-projects")).toHaveText("1");
    await expect(shown(page, "kpi-created-projects").getByTestId("kpi-comparison")).toHaveAttribute("data-change", "same");
    await expect(kpi(page, "active-employees")).toHaveText("1");
    // The chart is drawn, and its table says the same as the figures.
    const chart = shown(page, "overview-task-series");
    await expect(chart.getByTestId("series-chart").locator("svg").first()).toBeVisible();
    await chart.getByText("View as table").click();
    const table = shown(page, "overview-task-series-table");
    await expect(table.locator("tbody tr")).toHaveCount(30);
    const sum = async (column: number) =>
      (await table.locator(`tbody tr td:nth-of-type(${column})`).allTextContents()).reduce((total, text) => total + Number(text), 0);
    expect(await sum(1)).toBe(5);
    expect(await sum(2)).toBe(2);

    // Last 7 days: the period changes in the URL, and every flow figure with it. As-of-today figures do not move.
    await shown(page, "range-filter").getByRole("link", { name: "Last 7 days" }).click();
    await expect(page).toHaveURL(/\?range=7d$/);
    await expect(shown(page, "range-filter").getByRole("link", { name: "Last 7 days" })).toHaveAttribute("aria-current", "true");
    await expect(kpi(page, "completed-tasks")).toHaveText("1");
    await expect(kpi(page, "created-tasks")).toHaveText("2");
    await expect(kpi(page, "created-projects")).toHaveText("0");
    await expect(kpi(page, "open-tasks")).toHaveText("3");
    await expect(shown(page, "kpi-completed-tasks").getByTestId("kpi-comparison")).toHaveAttribute("data-change", "new");
    await expect(shown(page, "overview-task-series-table").locator("tbody tr")).toHaveCount(7);
    // It survives a reload, and travels to the other sections.
    await page.reload();
    await expect(kpi(page, "created-tasks")).toHaveText("2");
    await shown(page, "analytics-nav").getByRole("link", { name: "Tasks" }).click();
    await expect(page).toHaveURL(new RegExp(`${base}/tasks\\?range=7d$`));
    await expect(kpi(page, "created-tasks")).toHaveText("2");
    await expect(shown(page, "range-filter").getByRole("link", { name: "Last 7 days" })).toHaveAttribute("aria-current", "true");

    // All time: no comparison is shown, because there is nothing to compare with.
    await shown(page, "range-filter").getByRole("link", { name: "All time" }).click();
    await expect(page).toHaveURL(/range=all$/);
    await expect(kpi(page, "created-tasks")).toHaveText("8");
    await expect(kpi(page, "completed-tasks")).toHaveText("4");
    await expect(shown(page, "kpi-created-tasks").getByTestId("kpi-comparison")).toHaveCount(0);
    await expect(shown(page, "range-summary")).toContainText("no earlier period to compare with");

    // A custom range, through the form.
    const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
    const custom = page.getByRole("form", { name: "Custom period" });
    await custom.getByLabel("From").fill(day(-25));
    await custom.getByLabel("To").fill(day(-10));
    await custom.getByRole("button", { name: "Apply custom range" }).click();
    await expect(page).toHaveURL(new RegExp(`range=custom&from=${day(-25)}&to=${day(-10)}`));
    await expect(kpi(page, "created-tasks")).toHaveText("3");
    await expect(kpi(page, "completed-tasks")).toHaveText("1");
    // Hostile or broken parameters fall back to the default instead of failing or being trusted.
    for (const query of ["range=custom&from=2026-02-30&to=nonsense", "range=%27%3B%20DROP%20TABLE%20tasks%3B--", "range=custom", "from=2020-01-01&to=2020-01-02", "range=forever&range=all"]) {
      const response = await page.goto(`${base}/tasks?${query}`);
      expect(response?.status(), query).toBe(200);
      await expect(shown(page, "range-summary"), query).toContainText("Compared with the 30 days before it");
      await expect(kpi(page, "created-tasks"), query).toHaveText("5");
    }
    // An inverted custom range is read the right way round.
    await page.goto(`${base}/tasks?range=custom&from=${day(-10)}&to=${day(-25)}`);
    await expect(kpi(page, "created-tasks")).toHaveText("3");

    // Task distributions, read from the tables beside the charts.
    await page.goto(`${base}/tasks`);
    await expect(shown(page, "tasks-by-status").getByTestId("category-chart").locator("svg").first()).toBeVisible();
    const rowsOf = async (testId: string) => (await shown(page, testId).locator("tbody tr").allTextContents()).map((text) => text.replace(/\s+/g, " ").trim());
    expect(await rowsOf("tasks-by-status-table")).toEqual(["To do2", "In progress1", "In review0", "Done4", "Cancelled1"]);
    expect(await rowsOf("tasks-by-priority-table")).toEqual(["Low0", "Medium1", "High1", "Urgent1"]);
    await expect(kpi(page, "cancelled-tasks")).toHaveText("1");
    await expect(shown(page, "kpi-completion-rate")).toContainText("4 done ÷ 7 not cancelled");

    // Drill-down: a figure leads to exactly the records behind it, with the period kept.
    await page.goto(`${base}?range=7d`);
    await shown(page, "kpi-overdue-tasks").click();
    await expect(page).toHaveURL(new RegExp(`${base}/tasks/report\\?range=7d&state=overdue$`));
    await expect(shown(page, "report-count")).toHaveText("Showing 1–2 of 2");
    await expect(shown(page, "task-report-table").locator("tbody tr")).toHaveCount(2);
    // The task named like a formula is shown as plain text, and links to the task.
    await shown(page, "task-report-table").getByRole("link", { name: FORMULA_TITLE }).click();
    await expect(page).toHaveURL(new RegExp(`/${slug}/projects/${alpha}/tasks/[0-9a-f-]{36}$`));
    await page.goto(`${base}?range=7d`);
    await shown(page, "kpi-completed-tasks").click();
    await expect(page).toHaveURL(/range=7d&basis=completed$/);
    await expect(shown(page, "report-count")).toHaveText("Showing 1–1 of 1");
    await expect(shown(page, "task-report-table")).toContainText("Done this week");
    // Changing the period on the report keeps its filter.
    await shown(page, "range-filter").getByRole("link", { name: "Last 90 days" }).click();
    await expect(page).toHaveURL(/basis=completed/);
    await expect(page).toHaveURL(/range=90d/);
    await expect(shown(page, "report-count")).toHaveText("Showing 1–4 of 4");
    // From a status in the table to the report for that status.
    await page.goto(`${base}/tasks`);
    await shown(page, "tasks-by-status-table").getByRole("link", { name: "Cancelled" }).click();
    await expect(page).toHaveURL(/status=CANCELLED$/);
    await expect(shown(page, "task-report-table").locator("tbody tr")).toHaveCount(1);
    // The report's own filter form works and keeps the period.
    const filter = page.getByRole("search", { name: "Filter tasks" });
    await filter.getByLabel("Status").selectOption("DONE");
    await filter.getByLabel("Period applies to").selectOption("completed");
    await filter.getByRole("button", { name: "Apply" }).click();
    await expect(page).toHaveURL(/basis=completed/);
    await expect(shown(page, "report-count")).toHaveText("Showing 1–2 of 2");

    // Projects: status figures link to the project list with that filter.
    await page.goto(`${base}/projects`);
    await expect(shown(page, "project-scope")).toContainText("Every project of the organization");
    expect(await rowsOf("projects-by-status-table")).toEqual(["Planned0", "Active1", "On hold0", "Completed1"]);
    expect(await rowsOf("projects-by-progress-table")).toEqual(["No tasks yet0", "Not started (0%)0", "1–49%0", "50–99%2", "All tasks done (100%)0"]);
    await expect(kpi(page, "overdue-projects")).toHaveText("1");
    await expect(shown(page, "project-progress-table").locator("tbody tr")).toHaveCount(1);
    await expect(shown(page, "project-progress-table")).toContainText("Alpha");
    await expect(shown(page, "project-progress-table")).toContainText("3 / 5");
    await expect(shown(page, "project-progress-table")).toContainText("60.0%");
    await expect(shown(page, "project-progress-table")).toContainText("Overdue");
    await shown(page, "projects-by-status-table").getByRole("link", { name: "Completed" }).click();
    await expect(page).toHaveURL(new RegExp(`/${slug}/projects\\?status=COMPLETED$`));
    await expect(shown(page, "project-list").getByRole("listitem")).toHaveCount(1);
    await expect(shown(page, "project-list")).toContainText("Beta");
  });

  test("exports download as CSV with the same rows as the screen, and a formula in a title arrives as text", async ({ page }) => {
    test.slow();
    const { email } = await registerAndVerify(page);
    const slug = await createOrganization(page, "Export House");
    await seedWork(slug, email);
    const base = `/${slug}/analytics`;

    // A real download from the page's own link.
    await page.goto(`${base}/tasks/report?state=overdue`);
    const [download] = await Promise.all([page.waitForEvent("download"), shown(page, "export-tasks").click()]);
    expect(download.suggestedFilename()).toMatch(/^nexus-tasks-\d{4}-\d{2}-\d{2}-to-\d{4}-\d{2}-\d{2}\.csv$/);

    const response = await page.request.get(`${base}/export/tasks?state=overdue`);
    expect(response.status()).toBe(200);
    expect(response.headers()["content-type"]).toBe("text/csv; charset=utf-8");
    expect(response.headers()["content-disposition"]).toMatch(/^attachment; filename="nexus-tasks-/);
    expect(response.headers()["cache-control"]).toContain("no-store");
    expect(response.headers()["x-content-type-options"]).toBe("nosniff");
    const body = await response.text();
    const rows = csvLines(body);
    expect(rows[0]).toBe("Task,Project,Status,Priority,Assignee,Due date,Overdue,Created (UTC),Completed (UTC)");
    // The same two tasks the report lists for this filter.
    expect(rows).toHaveLength(3);
    expect(body).toContain(`"'=HYPERLINK(""http://evil.test"",""Click me"")",Alpha,To do,High,`);
    expect(body).toContain("Beta leftover,Beta,To do,Medium,");
    // No cell starts with a formula character, no ids, nothing from the archived project.
    for (const row of rows.slice(1)) for (const cell of row.split(",")) expect(cell).not.toMatch(/^"?[=+@]/);
    expect(body).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/);
    expect(body).not.toContain("In the archived project");

    // Filters and the period apply to the export exactly as to the list.
    const completed = csvLines(await (await page.request.get(`${base}/export/tasks?range=7d&basis=completed`)).text());
    expect(completed).toHaveLength(2);
    expect(completed[1]).toContain("Done this week,Alpha,Done,");
    expect(csvLines(await (await page.request.get(`${base}/export/tasks`)).text())).toHaveLength(1 + 8);
    // Unknown filter values are ignored, as on the page.
    expect(csvLines(await (await page.request.get(`${base}/export/tasks?status=EVERYTHING&state=%27%20OR%201%3D1--`)).text())).toHaveLength(1 + 8);

    const projects = await (await page.request.get(`${base}/export/projects`)).text();
    expect(csvLines(projects)).toHaveLength(1 + 2);
    expect(projects).toContain(",Yes,5,3,60.0");
    expect(projects).not.toContain("Archived project");

    const workforce = csvLines(await (await page.request.get(`${base}/export/workforce`)).text());
    expect(workforce).toEqual(["Department,Active members", "(No department),1"]);
    const finance = csvLines(await (await page.request.get(`${base}/export/finance?range=7d`)).text());
    expect(finance[0]).toBe("Period start (UTC),Period,Currency,Invoiced,Payments recorded,Expenses submitted,Expenses paid");
    expect(finance).toHaveLength(1 + 7);
    expect(finance.slice(1).every((row) => row.endsWith(",day,USD,0.00,0.00,0.00,0.00"))).toBe(true);

    // A report that does not exist is a plain 404; other methods do nothing.
    expect(await status({ page }, `${base}/export/everything`)).toBe(404);
    expect(await status({ page }, `${base}/export/tasks/extra`)).toBe(404);
    const posted = await page.request.post(`${base}/export/tasks`, { maxRedirects: 0 });
    expect(posted.status()).toBeGreaterThanOrEqual(400);
    expect(await posted.text()).not.toContain("Alpha");
  });

  test("financial analytics keep each currency apart and follow the finance module's rules", async ({ page }) => {
    test.slow();
    await registerAndVerify(page);
    const slug = await createOrganization(page, "Ledger Lane");
    const base = `/${slug}/analytics/finance`;

    // Nothing yet: zeros in the organization's currency, and sentences instead of empty charts.
    await page.goto(base);
    await expect(shown(page, "finance-currency")).toHaveCount(1);
    await expect(kpi(page, "invoiced")).toHaveText("USD 0.00");
    await expect(shown(page, "finance-invoice-series-USD-empty")).toContainText("Nothing was invoiced");
    await expect(shown(page, "finance-invoice-status-USD-empty")).toBeVisible();

    // An issued invoice with a counted payment and a reversed one, through the application itself.
    await page.goto(`/${slug}/finance/clients`);
    await shown(page, "client-form").getByLabel("Client name").fill("Northwind");
    await page.getByRole("button", { name: "Create client" }).click();
    await expect(page).toHaveURL(/notice=client-created$/);
    await page.goto(`/${slug}/finance/invoices/new`);
    const form = shown(page, "invoice-form");
    await form.getByLabel("Client", { exact: true }).selectOption({ label: "Northwind" });
    await form.getByLabel("Due date").fill("2099-12-31");
    await form.getByLabel(/^Description/).fill("Consulting");
    await form.getByLabel(/^Unit price/).fill("1000");
    await form.getByRole("button", { name: "Create draft invoice" }).click();
    await expect(page).toHaveURL(/notice=invoice-created$/);
    // Still a draft: not invoiced.
    const invoiceUrl = page.url();
    await page.goto(base);
    await expect(kpi(page, "invoiced")).toHaveText("USD 0.00");
    await page.goto(invoiceUrl);
    await page.getByRole("button", { name: "Issue invoice" }).click();
    await page.getByRole("button", { name: "Confirm: issue this invoice" }).click();
    await expect(page).toHaveURL(/notice=invoice-issued$/);
    for (const amount of ["400", "100"]) {
      await shown(page, "payment-form").getByLabel(/^Amount/).fill(amount);
      await page.getByRole("button", { name: "Record payment" }).click();
      await expect(page).toHaveURL(/notice=payment-recorded$/);
    }
    await shown(page, "payment-row").filter({ hasText: "USD 100.00" }).getByRole("button", { name: "Reverse this payment" }).click();
    await page.getByLabel("Why is this payment being reversed?").fill("Entered twice");
    await page.getByRole("button", { name: "Reverse payment" }).click();
    await expect(page).toHaveURL(/notice=payment-reversed$/);

    // A second currency, without decimals: the organization switches, and an expense is paid in it.
    await sql(`UPDATE organizations SET currency = 'RWF' WHERE slug = $1`, [slug]);
    await sql(
      `WITH category AS (
         INSERT INTO expense_categories (id, organization_id, name, updated_at) SELECT gen_random_uuid(), id, 'General', now() FROM organizations WHERE slug = $1 RETURNING id, organization_id
       )
       INSERT INTO expenses (id, organization_id, title, amount, currency, category_id, expense_date, status, submitted_by_member_id, submitted_at, updated_at)
       SELECT gen_random_uuid(), c.organization_id, 'Taxi', 2500, 'RWF', c.id, current_date, 'SUBMITTED', m.id, now(), now()
         FROM category c JOIN organization_members m ON m.organization_id = c.organization_id AND m.role = 'OWNER'`,
      [slug],
    );

    await page.goto(base);
    await expect(shown(page, "multi-currency-note")).toContainText("2 currencies");
    await expect(shown(page, "finance-currency")).toHaveCount(2);
    const dollars = page.locator('[data-testid="finance-currency"][data-currency="USD"]');
    const francs = page.locator('[data-testid="finance-currency"][data-currency="RWF"]');
    // Invoiced counts the issued invoice; payments count 400, not the reversed 100; the balance is what is left.
    await expect(dollars.getByTestId("kpi-invoiced-value")).toHaveText("USD 1,000.00");
    await expect(dollars.getByTestId("kpi-payments-value")).toHaveText("USD 400.00");
    await expect(dollars.getByTestId("kpi-outstanding-value")).toHaveText("USD 600.00");
    await expect(dollars.getByTestId("kpi-overdue-value")).toHaveText("USD 0.00");
    await expect(dollars.getByTestId("kpi-expenses-submitted-value")).toHaveText("USD 0.00");
    await expect(dollars.getByTestId("kpi-invoiced").getByTestId("kpi-comparison")).toHaveAttribute("data-change", "new");
    // The other currency has only its own figures, in its own notation.
    await expect(francs.getByTestId("kpi-invoiced-value")).toHaveText("RWF 0");
    await expect(francs.getByTestId("kpi-expenses-submitted-value")).toHaveText("RWF 2,500");
    await expect(francs.getByTestId("kpi-expenses-paid-value")).toHaveText("RWF 0");
    // Nowhere is there a figure that adds them (3,500 or 1,000 + 2,500 in any notation).
    await expect(page.locator("main")).not.toContainText(/3[,.]?500/);
    // A chart per currency, and a status breakdown that links to the invoice list.
    await expect(dollars.getByTestId("series-chart").first().locator("svg").first()).toBeVisible();
    await expect(dollars.getByTestId("finance-invoice-status-table-USD")).toContainText("Partially paid1");
    await dollars.getByTestId("kpi-outstanding").click();
    await expect(page).toHaveURL(new RegExp(`/${slug}/finance/invoices\\?view=OUTSTANDING$`));
    await expect(shown(page, "invoice-row")).toHaveCount(1);

    // The overview shows the same amounts, per currency.
    await page.goto(`/${slug}/analytics`);
    await expect(shown(page, "overview-currency")).toHaveCount(2);
    await expect(page.locator('[data-testid="overview-currency"][data-currency="USD"]').getByTestId("kpi-payments-value")).toHaveText("USD 400.00");

    // The export keeps the currency in its own column and the amounts exact.
    const today = new Date().toISOString().slice(0, 10);
    const finance = csvLines(await (await page.request.get(`${base.replace("/finance", "")}/export/finance?range=7d`)).text());
    expect(finance).toHaveLength(1 + 2 * 7);
    expect(finance).toContain(`${today},day,USD,1000.00,400.00,0.00,0.00`);
    expect(finance).toContain(`${today},day,RWF,0,0,2500,0`);
  });
});

test.describe("who sees which analytics", () => {
  test("each role gets its own view, exports follow the same rules, and nothing leaks across organizations", async ({ page, browser }) => {
    test.slow();
    test.setTimeout(300_000);
    const { email: ownerEmail } = await registerAndVerify(page);
    const slug = await createOrganization(page, "Victim Analytics");
    const manager = await newUser(browser, "Mara Manager");
    const employee = await newUser(browser, "Emil Employee");
    const outsider = await newUser(browser, "Otto Outsider");
    const foreign = await newUser(browser, "Fiona Foreign");
    await addMember(slug, manager.email, "MANAGER");
    await addMember(slug, employee.email, "EMPLOYEE");
    const outsiderMember = await addMember(slug, outsider.email, "EMPLOYEE");
    const foreignSlug = await createOrganization(foreign.page, "Foreign Analytics");
    await seedWork(slug, ownerEmail, { manager: manager.email, employee: employee.email });
    // A project only the owner is on, with a secret name.
    const secret = await seedProject(slug, ownerEmail, "Secret Project Zeta", { createdDaysAgo: 2 });
    await seedTask(secret, "Secret task omega", { dueInDays: -2, createdDaysAgo: 2 });
    // A suspended member, for the count only owners and admins may see.
    await sql(`UPDATE organization_members SET status = 'SUSPENDED' WHERE id = $1`, [outsiderMember]);
    const base = `/${slug}/analytics`;
    const pages = [base, `${base}/projects`, `${base}/tasks`, `${base}/tasks/report`, `${base}/workforce`, `${base}/finance`];

    // Owner: the whole organization.
    await page.goto(`${base}/tasks`);
    await expect(shown(page, "task-scope")).toContainText("every project of the organization");
    await expect(kpi(page, "open-tasks")).toHaveText("4");
    await page.goto(`${base}/workforce`);
    await expect(kpi(page, "active-employees")).toHaveText("3");
    await expect(kpi(page, "suspended")).toHaveText("1");
    await expect(shown(page, "workforce-joined-series")).toBeVisible();

    // Manager: their projects only; the workforce without what is about inactive members.
    await manager.page.goto(base);
    await expect(shown(manager.page, "analytics-scope")).toContainText("your own view");
    await manager.page.goto(`${base}/projects`);
    await expect(shown(manager.page, "project-scope")).toContainText("The projects you lead or are a member of");
    await expect(manager.page.locator("main")).not.toContainText("Secret Project Zeta");
    await manager.page.goto(`${base}/tasks`);
    await expect(kpi(manager.page, "open-tasks")).toHaveText("3");
    await expect(shown(manager.page, "task-workload")).toContainText("Open work by assignee");
    await expect(shown(manager.page, "task-workload-table")).toContainText("Emil Employee");
    await manager.page.goto(`${base}/workforce`);
    await expect(kpi(manager.page, "active-employees")).toHaveText("3");
    await expect(kpi(manager.page, "suspended")).toHaveText("Not available");
    await expect(kpi(manager.page, "joined")).toHaveText("Not available");
    await expect(shown(manager.page, "workforce-limited")).toBeVisible();
    await expect(shown(manager.page, "workforce-joined-series")).toHaveCount(0);
    await manager.page.goto(`${base}/finance`);
    await expect(manager.page.getByRole("heading", { level: 1, name: "Financial analytics" })).toBeVisible();

    // Employee: a personal view. No workforce section, no organization finances, only their own workload.
    await employee.page.goto(base);
    await expect(shown(employee.page, "analytics-scope")).toContainText("your own view");
    await expect(shown(employee.page, "analytics-nav").getByRole("link")).toHaveText(["Overview", "Projects", "Tasks", "My expenses"]);
    await expect(kpi(employee.page, "active-projects")).toHaveText("1");
    await expect(kpi(employee.page, "open-tasks")).toHaveText("2"); // Alpha's two open tasks; Beta's and the secret project's are not theirs to see
    await expect(shown(employee.page, "kpi-active-employees")).toHaveCount(0);
    await expect(shown(employee.page, "kpi-invoiced")).toHaveCount(0);
    await expect(shown(employee.page, "kpi-outstanding")).toHaveCount(0);
    await expect(shown(employee.page, "kpi-expenses-submitted")).toContainText("Expenses you submitted");
    await employee.page.goto(`${base}/tasks`);
    await expect(shown(employee.page, "task-workload")).toContainText("Your open work");
    await expect(shown(employee.page, "task-workload-table").locator("tbody tr")).toHaveCount(1);
    await expect(shown(employee.page, "task-workload-table")).toContainText("(you)");
    await expect(shown(employee.page, "task-workload-table")).not.toContainText("Mara Manager");
    await employee.page.goto(`${base}/workforce`);
    await expect(shown(employee.page, "permission-denied")).toBeVisible();
    await expect(employee.page.locator("main")).not.toContainText(/Active employees|Suspended/);
    await employee.page.goto(`${base}/finance`);
    await expect(employee.page.getByRole("heading", { level: 1, name: "Your expenses" })).toBeVisible();
    await expect(shown(employee.page, "export-finance")).toHaveCount(0);
    // Asking the report for someone else's tasks narrows to their own; the secret project never appears.
    const managerMember = await sql<{ id: string }>(`SELECT m.id FROM organization_members m JOIN users u ON u.id = m.user_id JOIN organizations o ON o.id = m.organization_id WHERE o.slug = $1 AND u.email = $2`, [slug, manager.email.toLowerCase()]);
    await employee.page.goto(`${base}/tasks/report?assignee=${managerMember[0]!.id}`);
    await expect(shown(employee.page, "task-report-table").locator("tbody tr")).toHaveCount(2);
    await expect(shown(employee.page, "task-report-table")).not.toContainText("Write the brief");
    for (const path of pages) {
      const body = await (await employee.page.request.get(path)).text();
      expect(body, path).not.toContain("Secret Project Zeta");
      expect(body, path).not.toContain("Secret task omega");
      expect(body, path).not.toContain("Beta leftover");
    }

    // Exports: the same rules, checked by direct requests.
    expect(await status(employee, `${base}/export/workforce`)).toBe(404);
    expect(await status(employee, `${base}/export/finance`)).toBe(404);
    const employeeTasks = await (await employee.page.request.get(`${base}/export/tasks?range=all`)).text();
    expect(csvLines(employeeTasks)).toHaveLength(1 + 6);
    expect(employeeTasks).not.toMatch(/Secret|Beta/);
    const employeeProjects = csvLines(await (await employee.page.request.get(`${base}/export/projects`)).text());
    expect(employeeProjects).toHaveLength(1 + 1);
    const managerTasks = await (await manager.page.request.get(`${base}/export/tasks?range=all`)).text();
    expect(csvLines(managerTasks)).toHaveLength(1 + 8);
    expect(managerTasks).not.toContain("Secret");
    expect(await status(manager, `${base}/export/workforce`)).toBe(200);
    expect(await status(manager, `${base}/export/finance`)).toBe(200);
    expect(csvLines(await (await page.request.get(`${base}/export/tasks?range=all`)).text())).toHaveLength(1 + 9);

    // Another organization's owner: 404 for every page and export, and none of it in their own figures.
    for (const path of [...pages, `${base}/export/tasks`, `${base}/export/projects`, `${base}/export/workforce`, `${base}/export/finance`]) {
      expect(await status(foreign, path), `foreign ${path}`).toBe(404);
    }
    const navigation = await foreign.page.goto(`${base}/finance`);
    expect(navigation?.status()).toBe(404);
    await expect(foreign.page.getByRole("heading", { name: NOT_FOUND })).toBeVisible();
    await foreign.page.goto(`/${foreignSlug}/analytics/tasks`);
    await expect(shown(foreign.page, "no-task-analytics")).toBeVisible();
    const foreignExport = await (await foreign.page.request.get(`/${foreignSlug}/analytics/export/tasks?range=all`)).text();
    expect(csvLines(foreignExport)).toHaveLength(1);
    // Naming the victim's organization or ids in the query of one's own export changes nothing.
    const forged = await foreign.page.request.get(`/${foreignSlug}/analytics/export/tasks?range=all&orgSlug=${slug}&organizationId=${slug}&assignee=${managerMember[0]!.id}`);
    expect(csvLines(await forged.text())).toHaveLength(1);
    expect(await forged.text()).not.toMatch(LEAK);

    // Signed out: sign-in, for pages and exports alike.
    const anonymous = await browser.newContext();
    for (const path of [base, `${base}/workforce`, `${base}/export/tasks`, `${base}/export/finance`]) {
      const response = await anonymous.request.get(path, { maxRedirects: 0 });
      expect(response.status(), `signed out ${path}`).toBe(307);
      expect(response.headers().location).toContain("/sign-in?next=");
    }
    await anonymous.close();

    // The suspended member, and then a removed one, lose every page and export.
    for (const path of [base, `${base}/tasks`, `${base}/export/tasks`, `${base}/export/projects`]) expect(await status(outsider, path), `suspended ${path}`).toBe(404);
    await sql(`UPDATE organization_members m SET status = 'REMOVED', removed_at = now() FROM users u WHERE u.id = m.user_id AND u.email = $1 AND m.organization_id = (SELECT id FROM organizations WHERE slug = $2)`, [employee.email.toLowerCase(), slug]);
    for (const path of [base, `${base}/tasks/report`, `${base}/export/tasks`]) expect(await status(employee, path), `removed ${path}`).toBe(404);

    await closeAll(manager, employee, outsider, foreign);
  });
});

test.describe("page health", () => {
  test("analytics pages render charts without client-side errors, in both themes, on a phone, and empty states say so", async ({ page, browser }) => {
    test.slow();
    const { email } = await registerAndVerify(page);
    const empty = await createOrganization(page, "Nothing Yet");

    // Empty states: sentences, not blank charts and not invented numbers.
    await page.goto(`/${empty}/analytics`);
    await expect(kpi(page, "open-tasks")).toHaveText("0");
    await expect(kpi(page, "completion-rate")).toHaveText("No tasks yet");
    await expect(shown(page, "overview-task-series-empty")).toContainText("No tasks were created or completed");
    await expect(kpi(page, "invoiced")).toHaveText("USD 0.00");
    await page.goto(`/${empty}/analytics/projects`);
    await expect(shown(page, "no-project-analytics")).toBeVisible();
    await page.goto(`/${empty}/analytics/tasks`);
    await expect(shown(page, "no-task-analytics")).toBeVisible();
    await page.goto(`/${empty}/analytics/tasks/report`);
    await expect(shown(page, "no-report-tasks")).toBeVisible();

    const slug = await createOrganization(page, "Healthy Analytics");
    const long = await seedProject(slug, email, "A project with a deliberately long name to see how it wraps on a narrow screen", { dueInDays: -5, createdDaysAgo: 3 });
    await seedTask(long, "A task with a long title that should wrap inside its cell rather than widen the page", { dueInDays: -1, createdDaysAgo: 3, priority: "URGENT" });
    await seedTask(long, "Finished", { status: "DONE", createdDaysAgo: 10, completedDaysAgo: 1 });
    await seedWork(slug, email);
    const base = `/${slug}/analytics`;
    const paths = [base, `${base}/projects`, `${base}/tasks`, `${base}/tasks/report`, `${base}/workforce`, `${base}/finance`];

    const errors: string[] = [];
    const watch = (target: Page) => {
      target.on("pageerror", (error) => errors.push(error.message));
      target.on("console", (message) => {
        if (message.type() === "error") errors.push(message.text());
      });
    };

    for (const colorScheme of ["light", "dark"] as const) {
      const phone = await browser.newContext({ viewport: { width: 375, height: 740 }, colorScheme });
      await phone.addCookies(await page.context().cookies());
      const phonePage = await phone.newPage();
      watch(phonePage);
      for (const path of paths) {
        await phonePage.goto(path);
        await phonePage.waitForLoadState("networkidle");
        await expect(phonePage.getByRole("heading", { level: 1 })).toBeVisible();
        expect(await phonePage.evaluate(() => document.documentElement.scrollWidth), `${colorScheme} ${path}`).toBeLessThanOrEqual(375);
        expect(await phonePage.evaluate(() => document.documentElement.style.colorScheme), `${colorScheme} ${path}`).toBe(colorScheme);
      }
      // Charts are drawn at this width, in this theme, with their series colour resolved from the theme's tokens.
      await phonePage.goto(`${base}/tasks`);
      await phonePage.waitForLoadState("networkidle");
      const line = shown(phonePage, "task-series").locator("svg path.recharts-line-curve").first();
      await expect(line).toBeVisible();
      const stroke = await line.evaluate((element) => getComputedStyle(element).stroke);
      expect(stroke, colorScheme).toBe(colorScheme === "light" ? "rgb(37, 125, 224)" : "rgb(51, 140, 237)");
      await expect(phonePage.getByRole("navigation", { name: "Organization" }).getByRole("link", { name: "Analytics" })).toHaveAttribute("aria-current", "page");
      await expect(shown(phonePage, "analytics-nav").getByRole("link", { name: "Tasks" })).toHaveAttribute("aria-current", "page");
      await phonePage.screenshot({ path: `test-results/analytics-tasks-${colorScheme}-phone.png`, fullPage: true });
      await phone.close();
    }

    watch(page);
    for (const path of paths) {
      await page.goto(path);
      await page.waitForLoadState("networkidle");
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    }
    await page.goto(base);
    await page.waitForLoadState("networkidle");
    await page.screenshot({ path: "test-results/analytics-overview-desktop.png", fullPage: true });
    await page.goto(`${base}/tasks`);
    await page.waitForLoadState("networkidle");
    await page.screenshot({ path: "test-results/analytics-tasks-desktop.png", fullPage: true });

    // Every chart has a text alternative: a label on the chart and the same data as a table.
    for (const chart of await page.locator('[data-testid="series-chart"], [data-testid="category-chart"]').all()) {
      await expect(chart).toHaveAttribute("role", "img");
      expect((await chart.getAttribute("aria-label"))?.length).toBeGreaterThan(10);
    }
    expect(await page.locator('[data-testid="series-chart"], [data-testid="category-chart"]').count()).toBe(await page.locator("main details").count());

    // Keyboard: the period presets and a figure's link are reachable and operable without a mouse.
    await shown(page, "range-filter").getByRole("link", { name: "Last 7 days" }).focus();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/range=7d$/);
    await shown(page, "kpi-open-tasks").focus();
    await expect(shown(page, "kpi-open-tasks")).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/tasks\/report\?range=7d&state=open$/);

    expect(errors).toEqual([]);
  });
});
