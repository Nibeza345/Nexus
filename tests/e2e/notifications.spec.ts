import type { Page } from "@playwright/test";

import { addMember, sql } from "./support/database";
import { expect, registerAndVerify, test } from "./support/fixtures";
import { captureAction, createOrganization, newUser, NOT_FOUND, replayAction, type Visitor } from "./support/organizations";

/**
 * Notifications and the activity timeline in the browser, against the
 * production build. Notifications here are produced by real actions in the
 * interface (adding someone to a project, assigning a task), never inserted
 * for the purpose.
 */

const LEAK = /prisma|P20\d\d|SELECT |organization_members|NX0\d\d/;

const closeAll = async (...visitors: Visitor[]) => {
  for (const visitor of visitors) await visitor.context.close();
};
const shown = (page: Page, testId: string) => page.getByTestId(testId).filter({ visible: true });
const bell = (page: Page) => shown(page, "notification-bell");
const items = (page: Page) => shown(page, "notification-item");
const status = async (visitor: { page: Page }, path: string) => (await visitor.page.request.get(path, { maxRedirects: 0 })).status();

async function createProject(page: Page, slug: string, name: string) {
  await page.goto(`/${slug}/projects/new`);
  const form = shown(page, "project-form");
  await form.getByLabel("Project name").fill(name);
  await form.getByLabel("Status").selectOption("ACTIVE");
  await form.getByRole("button", { name: "Create project" }).click();
  await expect(page).toHaveURL(/\/projects\/[0-9a-f-]{36}\?notice=project-created$/);
  return new URL(page.url()).pathname.split("/").pop()!;
}

async function addToProject(page: Page, slug: string, projectId: string, person: RegExp) {
  await page.goto(`/${slug}/projects/${projectId}`);
  const form = shown(page, "add-project-member");
  const option = await form.getByLabel("Person to add").locator("option").filter({ hasText: person }).first().getAttribute("value");
  await form.getByLabel("Person to add").selectOption(option!);
  await form.getByRole("button", { name: "Add to project" }).click();
  await expect(page).toHaveURL(/notice=project-member-added$/);
}

async function addTask(page: Page, slug: string, projectId: string, title: string, assignee?: RegExp) {
  await page.goto(`/${slug}/projects/${projectId}`);
  const form = shown(page, "task-form");
  await form.getByLabel("Title").fill(title);
  if (assignee) {
    const value = await form.getByLabel("Assignee").locator("option").filter({ hasText: assignee }).first().getAttribute("value");
    await form.getByLabel("Assignee").selectOption(value!);
  }
  await form.getByRole("button", { name: "Add task" }).click();
  await expect(page).toHaveURL(/notice=task-created$/);
}

async function setProjectStatus(page: Page, slug: string, projectId: string, value: string) {
  await page.goto(`/${slug}/projects/${projectId}/edit`);
  const form = shown(page, "project-form");
  await form.getByLabel("Status").selectOption(value);
  await form.getByRole("button", { name: "Save project" }).click();
  await expect(page).toHaveURL(/notice=project-saved$/);
}

const notificationsOf = (slug: string, email: string) =>
  sql<{ id: string; type: string; title: string; read: boolean }>(
    `SELECT n.id, n.type::text, n.title, n.read_at IS NOT NULL AS read
       FROM notifications n
       JOIN organization_members m ON m.id = n.recipient_member_id JOIN users u ON u.id = m.user_id
       JOIN organizations o ON o.id = n.organization_id
      WHERE o.slug = $1 AND u.email = $2 ORDER BY n.created_at DESC, n.id DESC`,
    [slug, email.toLowerCase()],
  );

test.describe("notifications", () => {
  test("arrive for the right person, show on the bell, and can be read, opened and switched off", async ({ page, browser }) => {
    test.slow();
    await registerAndVerify(page);
    const slug = await createOrganization(page, "Signal Works");
    const employee = await newUser(browser, "Emil Employee");
    await addMember(slug, employee.email, "EMPLOYEE");
    const base = `/${slug}/notifications`;

    // Nothing yet: the bell says so, and the page has an honest empty state.
    await employee.page.goto(`/${slug}`);
    await expect(bell(employee.page)).toHaveAccessibleName("Notifications: none unread");
    await expect(shown(employee.page, "notification-badge")).toHaveCount(0);
    await bell(employee.page).click();
    await expect(employee.page).toHaveURL(new RegExp(`${base}$`));
    await expect(shown(employee.page, "no-notifications")).toContainText("No notifications yet.");
    await expect(shown(employee.page, "unread-count")).toContainText("You have no unread notifications");

    // The owner adds them to a project and assigns them a task, in the interface.
    const projectId = await createProject(page, slug, "Lighthouse");
    await addToProject(page, slug, projectId, /Emil Employee/);
    await addTask(page, slug, projectId, "Paint the lantern room", /Emil Employee/);
    // The owner did all of it and is told nothing about their own actions.
    await page.goto(`/${slug}`);
    await expect(bell(page)).toHaveAccessibleName("Notifications: none unread");
    await page.goto(base);
    await expect(shown(page, "no-notifications")).toBeVisible();

    // The employee's bell, on any page of the organization, counts both.
    await employee.page.goto(`/${slug}/employees`);
    await expect(bell(employee.page)).toHaveAccessibleName("Notifications: 2 unread");
    await expect(shown(employee.page, "notification-badge")).toHaveText("2");
    await bell(employee.page).click();
    await expect(shown(employee.page, "unread-count")).toContainText("2 unread");
    await expect(items(employee.page)).toHaveCount(2);
    await expect(shown(employee.page, "notification-title")).toHaveText(["You were assigned “Paint the lantern room”", "You were added to “Lighthouse”"]);
    await expect(items(employee.page).first().getByTestId("notification-body")).toHaveText(/assigned you this task in “Lighthouse”\.$/);
    await expect(shown(employee.page, "unread-badge")).toHaveCount(2);
    await expect(items(employee.page).first().locator("time")).toHaveAttribute("datetime", /^\d{4}-\d{2}-\d{2}T/);

    // Mark one as read: it stays in the list, read; the bell and the count follow.
    await items(employee.page).nth(1).getByRole("button", { name: "Mark as read" }).click();
    await expect(employee.page).toHaveURL(/notice=notification-read$/);
    await expect(shown(employee.page, "unread-count")).toContainText("1 unread");
    await expect(bell(employee.page)).toHaveAccessibleName("Notifications: 1 unread");
    await expect(items(employee.page).nth(1)).toHaveAttribute("data-read", "true");
    await expect(items(employee.page).nth(1).getByRole("button", { name: "Mark as read" })).toHaveCount(0);
    // The unread filter lives in the URL.
    await employee.page.getByRole("navigation", { name: "Show" }).getByRole("link", { name: /^Unread/ }).click();
    await expect(employee.page).toHaveURL(/\?show=unread$/);
    await expect(items(employee.page)).toHaveCount(1);
    await employee.page.reload();
    await expect(items(employee.page)).toHaveCount(1);

    // Open the other: it is marked read and leads to the task.
    await items(employee.page).first().getByRole("button", { name: "Open" }).click();
    await expect(employee.page).toHaveURL(new RegExp(`/${slug}/projects/${projectId}/tasks/[0-9a-f-]{36}$`));
    await expect(employee.page.getByRole("heading", { level: 1 })).toContainText("Paint the lantern room");
    await expect(bell(employee.page)).toHaveAccessibleName("Notifications: none unread");
    await employee.page.goto(`${base}?show=unread`);
    await expect(shown(employee.page, "no-unread-notifications")).toContainText("Nothing unread.");
    expect((await notificationsOf(slug, employee.email)).map((row) => row.read)).toEqual([true, true]);

    // Two more events, then "mark all as read".
    await setProjectStatus(page, slug, projectId, "ON_HOLD");
    await addTask(page, slug, projectId, "Order new glass", /Emil Employee/);
    await employee.page.goto(base);
    await expect(shown(employee.page, "unread-count")).toContainText("2 unread");
    await expect(shown(employee.page, "notification-title").first()).toHaveText("You were assigned “Order new glass”");
    await expect(shown(employee.page, "notification-title").nth(1)).toHaveText("“Lighthouse” is now on hold");
    await shown(employee.page, "mark-all-read").getByRole("button", { name: "Mark all as read" }).click();
    await expect(employee.page).toHaveURL(/notice=notifications-read$/);
    await expect(employee.page.getByText("All notifications marked as read.").first()).toBeVisible();
    await expect(shown(employee.page, "unread-badge")).toHaveCount(0);
    await expect(shown(employee.page, "mark-all-read")).toHaveCount(0);
    await expect(shown(employee.page, "notification-badge")).toHaveCount(0);
    await expect(items(employee.page)).toHaveCount(4);

    // Preferences: the mandatory kind is shown and locked; switching work notifications off stops them.
    const preferences = shown(employee.page, "notification-preferences");
    await expect(preferences.getByLabel("Your membership")).toBeChecked();
    await expect(preferences.getByLabel("Your membership")).toBeDisabled();
    await preferences.getByLabel("Projects and tasks").uncheck();
    await preferences.getByRole("button", { name: "Save preferences" }).click();
    await expect(employee.page).toHaveURL(/notice=preferences-saved$/);
    await expect(shown(employee.page, "notification-preferences").getByLabel("Projects and tasks")).not.toBeChecked();
    await addTask(page, slug, projectId, "Not announced", /Emil Employee/);
    await employee.page.goto(base);
    await expect(items(employee.page)).toHaveCount(4);
    await expect(bell(employee.page)).toHaveAccessibleName("Notifications: none unread");
    expect(await notificationsOf(slug, employee.email)).toHaveLength(4);

    // Taken off the project: what the notifications said about it is no longer shown, and nothing can be opened.
    await sql(`UPDATE tasks SET assignee_member_id = NULL WHERE project_id = $1`, [projectId]);
    await sql(`DELETE FROM project_members pm USING organization_members m, users u WHERE pm.member_id = m.id AND m.user_id = u.id AND pm.project_id = $1 AND u.email = $2`, [projectId, employee.email.toLowerCase()]);
    await employee.page.goto(base);
    await expect(items(employee.page)).toHaveCount(4);
    for (const item of await items(employee.page).all()) {
      await expect(item).toHaveAttribute("data-available", "false");
      await expect(item.getByRole("button", { name: "Open" })).toHaveCount(0);
    }
    await expect(shown(employee.page, "notification-title").first()).toHaveText("A notification about a task you can no longer open.");
    await expect(employee.page.locator("main")).not.toContainText(/Lighthouse|lantern|glass/);

    await closeAll(employee);
  });

  test("belong to their recipient: nobody else can read or mark them, by any request", async ({ page, browser }) => {
    test.slow();
    test.setTimeout(240_000);
    await registerAndVerify(page);
    const slug = await createOrganization(page, "Private Notices");
    const anna = await newUser(browser, "Anna Analyst");
    const boris = await newUser(browser, "Boris Builder");
    const foreign = await newUser(browser, "Fiona Foreign");
    await addMember(slug, anna.email, "EMPLOYEE");
    const borisMember = await addMember(slug, boris.email, "MANAGER");
    const foreignSlug = await createOrganization(foreign.page, "Foreign Notices");
    const base = `/${slug}/notifications`;

    const projectId = await createProject(page, slug, "Private Project");
    await addToProject(page, slug, projectId, /Anna Analyst/);
    await addToProject(page, slug, projectId, /Boris Builder/);
    await addTask(page, slug, projectId, "Anna's confidential task", /Anna Analyst/);
    await addTask(page, slug, projectId, "Boris's confidential task", /Boris Builder/);

    // Each sees only their own.
    await anna.page.goto(base);
    await expect(items(anna.page)).toHaveCount(2);
    await expect(anna.page.locator("main")).not.toContainText("Boris's confidential task");
    await boris.page.goto(base);
    await expect(items(boris.page)).toHaveCount(2);
    await expect(boris.page.locator("main")).not.toContainText("Anna's confidential task");
    const borisBefore = await notificationsOf(slug, boris.email);
    const annaBefore = await notificationsOf(slug, anna.email);
    expect(borisBefore.every((row) => !row.read)).toBe(true);

    // Anna's genuine "mark as read" request, captured...
    const markRequest = await captureAction(anna.page, base, async () => {
      await items(anna.page).first().getByRole("button", { name: "Mark as read" }).click();
    });
    await expect(anna.page).toHaveURL(/notice=notification-read$/);
    // ...and replayed, by her, naming Boris's notifications, a made-up id, and nonsense.
    const responses = [];
    for (const target of [...borisBefore.map((row) => row.id), "018f2b6c-7a10-7000-8000-00000000dead", "not-an-id", "' OR 1=1 --"]) {
      responses.push(await replayAction(anna.context, markRequest, { notificationId: target }));
    }
    // "Open" is the same action family: it cannot be used to learn where Boris's notification leads.
    const openRequest = await captureAction(anna.page, base, async () => {
      await items(anna.page).nth(1).getByRole("button", { name: "Open" }).click();
    });
    await expect(anna.page).toHaveURL(/\/projects\//);
    for (const row of borisBefore) {
      const response = await replayAction(anna.context, openRequest, { notificationId: row.id });
      responses.push(response);
      expect(response.headers()["x-action-redirect"] ?? "").not.toContain("/tasks/");
    }
    // The owner cannot touch a member's notifications either: there is no such power.
    for (const row of borisBefore) responses.push(await replayAction(page.context(), markRequest, { notificationId: row.id }));
    // Another organization's owner: 404 here, and nothing through their own organization.
    expect((await replayAction(foreign.context, markRequest, { notificationId: borisBefore[0]!.id })).status()).toBe(404);
    responses.push(await replayAction(foreign.context, markRequest, { orgSlug: foreignSlug, notificationId: borisBefore[0]!.id }, `/${foreignSlug}/notifications`));

    expect(await notificationsOf(slug, boris.email)).toEqual(borisBefore);
    for (const response of responses) {
      const body = await response.text();
      expect(body).not.toMatch(LEAK);
      expect(body).not.toContain("Boris's confidential task");
    }

    // "Mark all as read" marks one's own, and only one's own.
    await boris.page.goto(base);
    const markAllRequest = await captureAction(boris.page, base, async () => {
      await shown(boris.page, "mark-all-read").getByRole("button", { name: "Mark all as read" }).click();
    });
    await expect(boris.page).toHaveURL(/notice=notifications-read$/);
    expect((await notificationsOf(slug, boris.email)).every((row) => row.read)).toBe(true);
    await addTask(page, slug, projectId, "A second task for Boris", /Boris Builder/);
    await replayAction(anna.context, markAllRequest);
    await replayAction(page.context(), markAllRequest);
    expect((await notificationsOf(slug, boris.email))[0]).toMatchObject({ title: "You were assigned “A second task for Boris”", read: false });

    // Preferences: saving one's own cannot be aimed at someone else. There is no member in the request to change.
    await boris.page.goto(base);
    const preferenceRequest = await captureAction(boris.page, base, async () => {
      await shown(boris.page, "notification-preferences").getByLabel("Expenses").uncheck();
      await shown(boris.page, "notification-preferences").getByRole("button", { name: "Save preferences" }).click();
    });
    await expect(boris.page).toHaveURL(/notice=preferences-saved$/);
    await replayAction(anna.context, preferenceRequest);
    const preferences = await sql<{ email: string; category: string; enabled: boolean }>(
      `SELECT u.email, p.category::text, p.enabled FROM notification_preferences p
         JOIN organization_members m ON m.id = p.member_id JOIN users u ON u.id = m.user_id JOIN organizations o ON o.id = p.organization_id
        WHERE o.slug = $1 ORDER BY u.email, p.category`,
      [slug],
    );
    // Boris has his choice. Anna's replay stored a choice for Anna (the request carries no member), never for Boris.
    expect(preferences.filter((row) => row.email === boris.email.toLowerCase() && row.category === "EXPENSES")).toEqual([expect.objectContaining({ enabled: false })]);
    expect(preferences.filter((row) => row.email === boris.email.toLowerCase())).toHaveLength(3);
    expect(preferences.every((row) => row.category !== "ACCOUNT")).toBe(true);

    // Real status codes: outsiders get 404, signed-out visitors go to sign-in.
    for (const path of [base, `${base}?show=unread`, `/${slug}/activity`]) expect(await status(foreign, path), `foreign ${path}`).toBe(404);
    const navigation = await foreign.page.goto(base);
    expect(navigation?.status()).toBe(404);
    await expect(foreign.page.getByRole("heading", { name: NOT_FOUND })).toBeVisible();
    const anonymous = await browser.newContext();
    for (const path of [base, `/${slug}/activity`]) {
      const response = await anonymous.request.get(path, { maxRedirects: 0 });
      expect(response.status(), `signed out ${path}`).toBe(307);
      expect(response.headers().location).toContain("/sign-in?next=");
    }
    await anonymous.close();

    // Suspended: no page, no bell, and the captured requests do nothing.
    await sql(`UPDATE organization_members SET status = 'SUSPENDED' WHERE id = $1`, [borisMember]);
    for (const path of [base, `/${slug}/activity`, `/${slug}`]) expect(await status(boris, path), `suspended ${path}`).toBe(404);
    expect((await replayAction(boris.context, markAllRequest)).status()).toBe(404);
    expect((await notificationsOf(slug, boris.email))[0]).toMatchObject({ read: false });
    // Anna's own notifications were never affected by any of this.
    expect((await notificationsOf(slug, anna.email)).map((row) => row.id).sort()).toEqual(annaBefore.map((row) => row.id).sort());

    await closeAll(anna, boris, foreign);
  });
});

test.describe("the activity timeline", () => {
  test("shows each role its own history, keeps filters in the URL, and does not rewrite the past", async ({ page, browser }) => {
    test.slow();
    test.setTimeout(240_000);
    await registerAndVerify(page);
    const slug = await createOrganization(page, "History House");
    const manager = await newUser(browser, "Mara Manager");
    const employee = await newUser(browser, "Emil Employee");
    await addMember(slug, manager.email, "MANAGER");
    await addMember(slug, employee.email, "EMPLOYEE");
    const base = `/${slug}/activity`;

    const projectId = await createProject(page, slug, "Old Name");
    await addToProject(page, slug, projectId, /Emil Employee/);
    await addTask(page, slug, projectId, "Timeline task", /Emil Employee/);
    const secretId = await createProject(page, slug, "Secret Project Zeta");
    await addTask(page, slug, secretId, "Secret task omega");
    await page.goto(`/${slug}/departments`);
    await shown(page, "department-form").getByLabel("Department name").fill("Research");
    await page.getByRole("button", { name: "Create department" }).click();
    await expect(page).toHaveURL(/notice=department-created$/);
    await page.goto(`/${slug}/finance/clients`);
    await shown(page, "client-form").getByLabel("Client name").fill("Hidden Client Ltd");
    await page.getByRole("button", { name: "Create client" }).click();
    await expect(page).toHaveURL(/notice=client-created$/);

    // Reached from the organization navigation.
    await page.goto(`/${slug}`);
    await page.getByRole("navigation", { name: "Organization" }).getByRole("link", { name: "Activity" }).click();
    await expect(page).toHaveURL(new RegExp(`${base}$`));
    await expect(page.getByRole("heading", { level: 1, name: "Activity" })).toBeVisible();
    await expect(shown(page, "activity-scope")).toContainText("Everything recorded in History House");
    const entries = shown(page, "activity-item");
    // Reads the labels once the list for the current address has been rendered (the count line is part of it).
    const labels = async (target: Page) => {
      await expect(shown(target, "activity-count")).toBeVisible();
      return shown(target, "activity-label").allTextContents();
    };

    // The owner sees every kind of entry: organization, projects, tasks, department, client.
    const all = await labels(page);
    for (const label of ["Organization created", "Project created", "Project member added", "Task created", "Department created", "Client added"]) expect(all, label).toContain(label);
    // Newest first, with the actor, a sentence built from what was recorded, and the record as it is called now.
    const created = entries.filter({ hasText: "Created a project (active)" }).last();
    await expect(created.getByTestId("activity-actor")).toContainText("(you)");
    await expect(created.getByTestId("activity-summary")).toHaveText(/^Created a project \(active\), led by .+\.$/);
    await expect(created.getByTestId("activity-target")).toContainText("Project, now called Old Name");
    await expect(entries.filter({ hasText: "Created the department “Research”." })).toHaveCount(1);
    await expect(entries.filter({ hasText: "assigned to Emil Employee" })).toHaveCount(1);

    // Filters go into the URL and survive a reload.
    const filter = page.getByRole("search", { name: "Filter activity" });
    await filter.getByLabel("Category").selectOption("tasks");
    await filter.getByRole("button", { name: "Apply" }).click();
    await expect(page).toHaveURL(/category=tasks/);
    await expect(shown(page, "activity-count")).toContainText("of 2, newest first");
    expect(new Set(await labels(page))).toEqual(new Set(["Task created"]));
    await page.reload();
    await expect(filter.getByLabel("Category")).toHaveValue("tasks");
    await expect(entries).toHaveCount(2);
    await filter.getByLabel("Done by").selectOption("me");
    await filter.getByLabel("About").selectOption("task");
    await filter.getByRole("button", { name: "Apply" }).click();
    await expect(page).toHaveURL(/actor=me/);
    await expect(page).toHaveURL(/type=task/);
    await expect(entries).toHaveCount(2);
    await filter.getByRole("link", { name: "Clear" }).click();
    await expect(page).toHaveURL(new RegExp(`${base}$`));
    // Search: the kind of event, and names the trail itself recorded.
    await filter.getByLabel(/^Search/).fill("research");
    await filter.getByRole("button", { name: "Apply" }).click();
    await expect(page).toHaveURL(/q=research/);
    await expect(entries).toHaveCount(1);
    await page.goto(`${base}?q=${encodeURIComponent("client added")}`);
    await expect(entries).toHaveCount(1);
    // A wildcard is a literal character; a date range with nothing in it says so.
    await page.goto(`${base}?q=%25`);
    await expect(shown(page, "no-matching-activity")).toBeVisible();
    await page.goto(`${base}?from=2001-01-01&to=2001-12-31`);
    await expect(shown(page, "no-matching-activity")).toContainText("No activity matches these filters.");
    // Hostile or broken parameters are ignored, not trusted.
    const hostile = await page.goto(`${base}?category=everything&type=%27%3B%20DROP%20TABLE%20activity_logs%3B--&actor=nobody&from=2026-02-30&page=-3`);
    expect(hostile?.status()).toBe(200);
    await expect(entries.first()).toBeVisible();

    // The past is not rewritten: renaming the project changes what it is called now, not what happened.
    await page.goto(`/${slug}/projects/${projectId}/edit`);
    await shown(page, "project-form").getByLabel("Project name").fill("New Name");
    await page.getByRole("button", { name: "Save project" }).click();
    await expect(page).toHaveURL(/notice=project-saved$/);
    await page.goto(`${base}?type=project`);
    await expect(entries.first().getByTestId("activity-summary")).toHaveText("Changed a project’s name.");
    const renamed = entries.filter({ hasText: "Created a project (active)" }).last();
    await expect(renamed.getByTestId("activity-target")).toContainText("Project, now called New Name");
    for (const sentence of await shown(page, "activity-summary").allTextContents()) expect(sentence).not.toMatch(/Old Name|New Name/);
    await renamed.getByRole("link", { name: "New Name" }).click();
    await expect(page).toHaveURL(new RegExp(`/${slug}/projects/${projectId}$`));

    // Pagination, with many more entries about the same task.
    await sql(
      `INSERT INTO activity_logs (id, organization_id, actor_member_id, action, entity_type, entity_id, metadata, created_at)
       SELECT gen_random_uuid(), t.organization_id, t.created_by_member_id, 'task.status_changed', 'task', t.id,
              '{"from":"TODO","to":"IN_PROGRESS"}'::jsonb, now() - make_interval(mins => n)
         FROM tasks t CROSS JOIN generate_series(1, 30) AS n
        WHERE t.project_id = $1 AND t.title = 'Timeline task'`,
      [projectId],
    );
    await page.goto(`${base}?category=tasks`);
    await expect(shown(page, "activity-count")).toContainText("Showing 1–25 of 32");
    await shown(page, "activity-pagination").getByRole("link", { name: "Next" }).click();
    await expect(page).toHaveURL(/category=tasks&page=2$/);
    await expect(shown(page, "activity-count")).toContainText("Showing 26–32 of 32");
    await expect(entries).toHaveCount(7);
    await page.goto(`${base}?category=tasks&page=999`);
    await expect(shown(page, "activity-count")).toContainText("Showing 26–32 of 32");

    // The employee: their project and its task, nothing else. No administration, no finance, no other project.
    await employee.page.goto(base);
    await expect(shown(employee.page, "activity-scope")).toContainText("the projects you are on");
    const theirs = new Set(await labels(employee.page));
    for (const hidden of ["Organization created", "Department created", "Client added"]) expect(theirs.has(hidden), hidden).toBe(false);
    for (const path of [base, `${base}?page=2`, `${base}?q=secret`, `${base}?q=research`, `${base}?category=finance`, `${base}?category=organization`, `${base}?type=department`]) {
      const body = await (await employee.page.request.get(path)).text();
      for (const secret of ["Secret Project Zeta", "Secret task omega", "Hidden Client", "Research", "Client added", "Department created"]) expect(body, `${path} ${secret}`).not.toContain(secret);
    }
    await employee.page.goto(`${base}?category=finance`);
    await expect(shown(employee.page, "no-matching-activity")).toBeVisible();
    // Their count is of their entries only: the project they are on (created, renamed, they were added) and its task.
    await employee.page.goto(`${base}?type=project`);
    await expect(shown(employee.page, "activity-count")).toContainText("of 3, newest first");
    // The "Done by" list offers only people they can see in the directory.
    const people = await employee.page.getByRole("search", { name: "Filter activity" }).getByLabel("Done by").locator("option").allTextContents();
    expect(people).toHaveLength(4); // anyone, me, the owner and the manager
    expect(people).toContain("Mara Manager");
    expect(people).not.toContain("Emil Employee");

    // The manager is on no project: no project entries, no administration; finance, which they may see, is there.
    await manager.page.goto(base);
    const managers = new Set(await labels(manager.page));
    expect(managers).toEqual(new Set(["Client added"]));
    await expect(manager.page.locator("main")).not.toContainText(/Secret|Research|Timeline task/);

    await closeAll(manager, employee);
  });
});

test.describe("page health", () => {
  test("notification and activity pages render without client-side errors, in both themes, on a phone", async ({ page, browser }) => {
    test.slow();
    await registerAndVerify(page);
    const slug = await createOrganization(page, "Healthy Signals");
    const employee = await newUser(browser, "Emil Employee");
    await addMember(slug, employee.email, "EMPLOYEE");
    const projectId = await createProject(page, slug, "A project with a deliberately long name to see how a notification wraps on a narrow screen");
    await addToProject(page, slug, projectId, /Emil Employee/);
    await addTask(page, slug, projectId, "A task with a long title that should wrap inside the list rather than widen the page beyond the screen", /Emil Employee/);

    const errors: string[] = [];
    const watch = (target: Page) => {
      target.on("pageerror", (error) => errors.push(error.message));
      target.on("console", (message) => {
        if (message.type() === "error") errors.push(message.text());
      });
    };
    const paths = [`/${slug}/notifications`, `/${slug}/notifications?show=unread`, `/${slug}/activity`, `/${slug}/activity?category=tasks`];

    for (const colorScheme of ["light", "dark"] as const) {
      const phone = await browser.newContext({ viewport: { width: 375, height: 740 }, colorScheme });
      await phone.addCookies(await employee.context.cookies());
      const phonePage = await phone.newPage();
      watch(phonePage);
      for (const path of paths) {
        await phonePage.goto(path);
        await phonePage.waitForLoadState("networkidle");
        await expect(phonePage.getByRole("heading", { level: 1 })).toBeVisible();
        expect(await phonePage.evaluate(() => document.documentElement.scrollWidth), `${colorScheme} ${path}`).toBeLessThanOrEqual(375);
        expect(await phonePage.evaluate(() => document.documentElement.style.colorScheme), `${colorScheme} ${path}`).toBe(colorScheme);
      }
      // The bell is in the header at this width, with its count.
      await expect(bell(phonePage)).toBeVisible();
      await expect(shown(phonePage, "notification-badge")).toHaveText("2");
      await phonePage.goto(`/${slug}/notifications`);
      await phonePage.waitForLoadState("networkidle");
      await phonePage.screenshot({ path: `test-results/notifications-${colorScheme}-phone.png`, fullPage: true });
      await phone.close();
    }

    watch(page);
    for (const path of paths) {
      await page.goto(path);
      await page.waitForLoadState("networkidle");
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    }
    await page.goto(`/${slug}/activity`);
    await page.waitForLoadState("networkidle");
    await page.screenshot({ path: "test-results/activity-desktop.png", fullPage: true });
    await expect(page.getByRole("navigation", { name: "Organization" }).getByRole("link", { name: "Activity" })).toHaveAttribute("aria-current", "page");

    // Unread is said in words, not by weight or colour alone; and the bell works from the keyboard.
    watch(employee.page);
    await employee.page.goto(`/${slug}/notifications`);
    await employee.page.waitForLoadState("networkidle");
    await expect(shown(employee.page, "unread-badge").first()).toHaveText("Unread");
    await employee.page.goto(`/${slug}`);
    await employee.page.waitForLoadState("networkidle");
    await bell(employee.page).focus();
    await expect(bell(employee.page)).toBeFocused();
    await employee.page.keyboard.press("Enter");
    await expect(employee.page).toHaveURL(new RegExp(`/${slug}/notifications$`));
    await items(employee.page).first().getByRole("button", { name: "Mark as read" }).focus();
    await employee.page.keyboard.press("Enter");
    await expect(employee.page).toHaveURL(/notice=notification-read$/);

    expect(errors).toEqual([]);
    await closeAll(employee);
  });
});
