import type { Page } from "@playwright/test";

import { addMember, membership, project, projectMembers, sql, tasks } from "./support/database";
import { expect, registerAndVerify, test } from "./support/fixtures";
import {
  captureAction,
  createOrganization,
  newUser,
  NOT_FOUND,
  replayAction,
  type Visitor,
} from "./support/organizations";

/**
 * Projects and tasks in the browser, against the production build: the
 * working flows for each role, and what each role cannot do even by
 * forging requests.
 */

async function createProject(page: Page, slug: string, name: string, options: { lead?: string; description?: string } = {}) {
  await page.goto(`/${slug}/projects/new`);
  const form = page.getByTestId("project-form");
  await form.getByLabel("Project name").fill(name);
  if (options.description) await form.getByLabel("Description").fill(options.description);
  await form.getByLabel("Status").selectOption("ACTIVE");
  if (options.lead) await form.getByLabel("Project lead").selectOption({ label: options.lead });
  await form.getByRole("button", { name: "Create project" }).click();
  await expect(page).toHaveURL(/\/projects\/[0-9a-f-]{36}\?notice=project-created$/);
  return new URL(page.url()).pathname.split("/").pop()!;
}

async function addToProject(page: Page, slug: string, projectId: string, label: RegExp) {
  await page.goto(`/${slug}/projects/${projectId}`);
  const form = page.getByTestId("add-project-member");
  const option = await form.getByLabel("Person to add").locator("option").filter({ hasText: label }).first().getAttribute("value");
  await form.getByLabel("Person to add").selectOption(option!);
  await form.getByRole("button", { name: "Add to project" }).click();
  await expect(page).toHaveURL(/notice=project-member-added$/);
}

async function addTask(page: Page, slug: string, projectId: string, title: string, options: { assignee?: RegExp; priority?: string } = {}) {
  await page.goto(`/${slug}/projects/${projectId}`);
  const form = page.getByTestId("task-form");
  await form.getByLabel("Title").fill(title);
  if (options.priority) await form.getByLabel("Priority").selectOption(options.priority);
  if (options.assignee) {
    const value = await form.getByLabel("Assignee").locator("option").filter({ hasText: options.assignee }).first().getAttribute("value");
    await form.getByLabel("Assignee").selectOption(value!);
  }
  await form.getByRole("button", { name: "Add task" }).click();
  await expect(page).toHaveURL(/notice=task-created$/);
}

const taskRowOf = (page: Page, title: string) => page.getByTestId("task-row").filter({ hasText: title });

/** An organization with an owner (the test's page), a manager and an employee. */
async function team(page: Page, browser: Parameters<typeof newUser>[0], name: string) {
  const { email: ownerEmail } = await registerAndVerify(page);
  const slug = await createOrganization(page, name);
  const [manager, employee] = await Promise.all([newUser(browser, "Mara Manager"), newUser(browser, "Emil Employee")]);
  await addMember(slug, manager.email, "MANAGER");
  await addMember(slug, employee.email, "EMPLOYEE");
  return { slug, ownerEmail, manager, employee };
}

const closeAll = async (...visitors: Visitor[]) => {
  for (const visitor of visitors) await visitor.context.close();
};

test.describe("working on a project", () => {
  test("an owner sets up a project, staffs it and assigns work; the employee does the work", async ({ page, browser }) => {
    test.slow();
    const { slug, manager, employee } = await team(page, browser, "Lakeside Builders");

    // Empty state first, then creation.
    await page.goto(`/${slug}/projects`);
    await expect(page.getByTestId("no-projects")).toContainText("No projects yet.");
    await page.getByRole("link", { name: "Create the first project" }).click();
    await expect(page).toHaveURL(new RegExp(`/${slug}/projects/new$`));
    const projectId = await createProject(page, slug, "Clinic Renovation", { lead: "Mara Manager (Manager)", description: "Phase one of the east wing." });

    await expect(page.getByRole("status")).toHaveText("Project created.");
    await expect(page.getByRole("heading", { level: 1 })).toContainText("Clinic Renovation");
    await expect(page.getByTestId("project-lead")).toHaveText("Mara Manager");
    await expect(page.getByTestId("project-description")).toHaveText("Phase one of the east wing.");
    await expect(page.getByTestId("no-tasks")).toBeVisible();
    // The lead is on the project from the start.
    await expect(page.getByTestId("project-member-row")).toHaveCount(1);
    expect(await project(slug, "Clinic Renovation")).toMatchObject({ id: projectId, status: "ACTIVE", archived: false, lead_email: manager.email });

    await addToProject(page, slug, projectId, /Emil Employee/);
    await expect(page.getByTestId("project-member-row")).toHaveCount(2);
    expect(await projectMembers(projectId)).toEqual([employee.email, manager.email].sort());

    await addTask(page, slug, projectId, "Order floor tiles", { assignee: /Emil Employee/, priority: "HIGH" });
    await addTask(page, slug, projectId, "Book the electrician");
    await expect(page.getByTestId("task-row")).toHaveCount(2);
    await expect(taskRowOf(page, "Order floor tiles").getByTestId("task-assignee")).toHaveText("Emil Employee");
    await expect(taskRowOf(page, "Book the electrician").getByTestId("task-assignee")).toHaveText("Unassigned");

    // The employee finds the work under "My tasks" and moves it along.
    await employee.page.goto(`/${slug}/tasks`);
    await expect(employee.page.getByTestId("task-row")).toHaveCount(1);
    const mine = taskRowOf(employee.page, "Order floor tiles");
    await expect(mine).toContainText("Clinic Renovation");
    await expect(mine).toContainText("High");
    await mine.getByLabel("Status of Order floor tiles", { exact: true }).selectOption("IN_PROGRESS");
    await mine.getByRole("button", { name: "Update status of Order floor tiles" }).click();
    await expect(employee.page).toHaveURL(new RegExp(`/${slug}/tasks\\?notice=task-status-changed$`));
    await expect(taskRowOf(employee.page, "Order floor tiles")).toContainText("In progress");
    expect(await tasks(projectId)).toMatchObject([
      { title: "Order floor tiles", status: "IN_PROGRESS", priority: "HIGH", assignee_email: employee.email },
      { title: "Book the electrician", status: "TODO", assignee_email: null },
    ]);

    // Done: it leaves the open list and the project shows one open task of two.
    await taskRowOf(employee.page, "Order floor tiles").getByLabel("Status of Order floor tiles", { exact: true }).selectOption("DONE");
    await taskRowOf(employee.page, "Order floor tiles").getByRole("button", { name: /Update status/ }).click();
    await expect(employee.page.getByTestId("no-my-tasks")).toBeVisible();
    await page.goto(`/${slug}/projects`);
    await expect(page.getByTestId("project-row")).toContainText("1 open of 2 tasks");

    await closeAll(manager, employee);
  });

  test("a manager edits a task, reassigns it and cancels another; the lead edits the project", async ({ page, browser }) => {
    test.slow();
    const { slug, manager, employee } = await team(page, browser, "Harbour Logistics");
    const projectId = await createProject(page, slug, "Warehouse Move", { lead: "Mara Manager (Manager)" });
    await addToProject(page, slug, projectId, /Emil Employee/);
    await addTask(page, slug, projectId, "Label the pallets");
    await addTask(page, slug, projectId, "Rent a forklift");

    // The manager (the lead) opens a task and edits it.
    await manager.page.goto(`/${slug}/projects/${projectId}`);
    await taskRowOf(manager.page, "Label the pallets").getByRole("link", { name: "Label the pallets" }).click();
    // The project page has a task form too (for adding): wait for the task's own page.
    await expect(manager.page).toHaveURL(/\/tasks\/[0-9a-f-]{36}$/);
    await expect(manager.page.getByRole("heading", { level: 1 })).toContainText("Label the pallets");
    const form = manager.page.getByTestId("task-form");
    await form.getByLabel("Title").fill("Label every pallet");
    await form.getByLabel("Priority").selectOption("URGENT");
    await form.getByLabel("Due date").fill("2026-12-20");
    const assignee = await form.getByLabel("Assignee").locator("option").filter({ hasText: "Emil Employee" }).getAttribute("value");
    await form.getByLabel("Assignee").selectOption(assignee!);
    await form.getByLabel("Status").selectOption("IN_REVIEW");
    await form.getByRole("button", { name: "Save task" }).click();
    await expect(manager.page).toHaveURL(/notice=task-saved$/);
    const edited = taskRowOf(manager.page, "Label every pallet");
    await expect(edited).toContainText("In review");
    await expect(edited).toContainText("Urgent");
    await expect(edited).toContainText("Due 20 Dec 2026");
    await expect(edited.getByTestId("task-assignee")).toHaveText("Emil Employee");

    // Cancel the other from the list.
    const other = taskRowOf(manager.page, "Rent a forklift");
    await other.getByLabel("Status of Rent a forklift", { exact: true }).selectOption("CANCELLED");
    await other.getByRole("button", { name: /Update status/ }).click();
    // (The row's own select lists "Cancelled" as an option, so wait for the save, then read the badge.)
    await expect(manager.page).toHaveURL(/notice=task-status-changed$/);
    await expect(taskRowOf(manager.page, "Rent a forklift")).toHaveAttribute("data-task-status", "CANCELLED");
    expect(await tasks(projectId)).toMatchObject([
      { title: "Label every pallet", status: "IN_REVIEW", priority: "URGENT", assignee_email: employee.email },
      { title: "Rent a forklift", status: "CANCELLED" },
    ]);

    // The lead edits the project; validation errors land on the field and keep what was typed.
    await manager.page.getByRole("link", { name: "Edit project" }).click();
    const projectForm = manager.page.getByTestId("project-form");
    await expect(manager.page.getByTestId("lead-fixed")).toContainText("Only an owner or admin can change the project lead.");
    await projectForm.getByLabel("Project name").fill("Warehouse Relocation");
    await projectForm.getByLabel("Start date").fill("2026-12-10");
    await projectForm.getByLabel("Due date").fill("2026-12-01");
    await projectForm.getByRole("button", { name: "Save project" }).click();
    await expect(manager.page.getByText("The due date cannot be before the start date.")).toBeVisible();
    await expect(projectForm.getByLabel("Project name")).toHaveValue("Warehouse Relocation");
    await projectForm.getByLabel("Due date").fill("2027-01-15");
    await projectForm.getByLabel("Status").selectOption("ON_HOLD");
    await projectForm.getByRole("button", { name: "Save project" }).click();
    await expect(manager.page).toHaveURL(/notice=project-saved$/);
    await expect(manager.page.getByRole("heading", { level: 1 })).toContainText("Warehouse Relocation");
    await expect(manager.page.getByRole("heading", { level: 1 })).toContainText("On hold");
    expect(await project(slug, "Warehouse Relocation")).toMatchObject({ status: "ON_HOLD", lead_email: manager.email });

    // Removing the employee unassigns their task and keeps it.
    const row = manager.page.getByTestId("project-member-row").filter({ hasText: employee.email });
    await row.getByRole("button", { name: /^Remove Emil Employee/ }).click();
    await row.getByRole("button", { name: /Confirm removing/ }).click();
    await expect(manager.page).toHaveURL(/notice=project-member-removed$/);
    await expect(manager.page.getByRole("status")).toContainText("Their tasks in it are now unassigned.");
    expect((await tasks(projectId))[0]).toMatchObject({ title: "Label every pallet", assignee_email: null });
    expect(await projectMembers(projectId)).toEqual([manager.email]);

    await closeAll(manager, employee);
  });

  test("filters and search narrow the lists and are kept in the address", async ({ page }) => {
    test.slow();
    await registerAndVerify(page);
    const slug = await createOrganization(page, "Filter Works");
    const projectId = await createProject(page, slug, "Alpha Rollout");
    await createProject(page, slug, "Beta Audit");
    for (const [title, priority] of [["Draft the plan", "LOW"], ["Plan the budget", "URGENT"], ["Sign contract", "MEDIUM"]] as const) {
      await addTask(page, slug, projectId, title, { priority });
    }
    await taskRowOf(page, "Sign contract").getByLabel("Status of Sign contract", { exact: true }).selectOption("DONE");
    await taskRowOf(page, "Sign contract").getByRole("button", { name: /Update status/ }).click();
    await expect(page).toHaveURL(/notice=task-status-changed$/);

    const filter = page.getByRole("search", { name: "Filter tasks" });
    await filter.getByLabel("Search by title").fill("plan");
    await filter.getByRole("button", { name: "Apply" }).click();
    await expect(page).toHaveURL(/[?&]q=plan/);
    await expect(page.getByTestId("task-row")).toHaveCount(2);

    await filter.getByLabel("Priority").selectOption("URGENT");
    await filter.getByRole("button", { name: "Apply" }).click();
    await expect(page.getByTestId("task-row")).toHaveCount(1);
    await expect(page.getByTestId("task-row")).toContainText("Plan the budget");

    await filter.getByLabel("Search by title").fill("nothing like this");
    await filter.getByRole("button", { name: "Apply" }).click();
    await expect(page.getByTestId("no-matching-tasks")).toBeVisible();
    await page.getByRole("link", { name: "Clear" }).click();
    await expect(page.getByTestId("task-row")).toHaveCount(3);

    await page.goto(`/${slug}/projects/${projectId}?status=DONE`);
    await expect(page.getByTestId("task-row")).toHaveCount(1);
    await page.goto(`/${slug}/projects/${projectId}?assignee=unassigned&status=TODO`);
    await expect(page.getByTestId("task-row")).toHaveCount(2);
    // Values that are not real filters are ignored, not passed on.
    await page.goto(`/${slug}/projects/${projectId}?status=%27%3B+DROP+TABLE+tasks&priority=NOPE`);
    await expect(page.getByTestId("task-row")).toHaveCount(3);

    // Project list: search and status.
    await page.goto(`/${slug}/projects`);
    await expect(page.getByTestId("project-row")).toHaveCount(2);
    const projects = page.getByRole("search", { name: "Filter projects" });
    await projects.getByLabel("Search by name").fill("beta");
    await projects.getByRole("button", { name: "Apply" }).click();
    await expect(page.getByTestId("project-row")).toHaveCount(1);
    await expect(page.getByTestId("project-row")).toContainText("Beta Audit");
    await page.goto(`/${slug}/projects?status=COMPLETED`);
    await expect(page.getByTestId("no-matching-projects")).toBeVisible();
  });

  test("archiving makes a project read-only and hides it from the default list; restoring brings it back", async ({ page, browser }) => {
    test.slow();
    const { slug, manager, employee } = await team(page, browser, "Seasonal Events");
    const projectId = await createProject(page, slug, "Summer Fair", { lead: "Mara Manager (Manager)" });
    await addToProject(page, slug, projectId, /Emil Employee/);
    await addTask(page, slug, projectId, "Book the marquee", { assignee: /Emil Employee/ });

    // Only owners and admins are offered the control.
    await manager.page.goto(`/${slug}/projects/${projectId}`);
    await expect(manager.page.getByRole("button", { name: "Archive project" })).toHaveCount(0);
    await page.goto(`/${slug}/projects/${projectId}`);
    await page.getByRole("button", { name: "Archive project" }).click();
    await page.getByRole("button", { name: "Confirm archive" }).click();
    await expect(page).toHaveURL(/notice=project-archived$/);
    await expect(page.getByTestId("archived-badge")).toBeVisible();
    expect(await project(slug, "Summer Fair")).toMatchObject({ archived: true });

    // Read-only for the owner, the lead and the assignee alike.
    for (const viewer of [page, manager.page, employee.page]) {
      await viewer.goto(`/${slug}/projects/${projectId}`);
      await expect(viewer.getByText("This project is archived.")).toBeVisible();
      await expect(viewer.getByTestId("task-form")).toHaveCount(0);
      await expect(viewer.getByTestId("add-project-member")).toHaveCount(0);
      await expect(viewer.getByRole("link", { name: "Edit project" })).toHaveCount(0);
      await expect(viewer.getByRole("button", { name: /Update status/ })).toHaveCount(0);
      await expect(viewer.getByTestId("task-row")).toHaveCount(1);
    }
    await employee.page.goto(`/${slug}/tasks`);
    await expect(employee.page.getByTestId("no-my-tasks")).toBeVisible();
    await manager.page.goto(`/${slug}/projects/${projectId}/edit`);
    await expect(manager.page.getByTestId("permission-denied")).toContainText("archived");

    // Out of the default list, in the archived one.
    await page.goto(`/${slug}/projects`);
    await expect(page.getByTestId("no-projects")).toBeVisible();
    await page.goto(`/${slug}/projects?show=archived`);
    await expect(page.getByTestId("project-row")).toContainText("Summer Fair");

    await page.goto(`/${slug}/projects/${projectId}`);
    await page.getByRole("button", { name: "Restore project" }).click();
    await expect(page).toHaveURL(/notice=project-restored$/);
    await expect(page.getByTestId("task-form")).toBeVisible();
    await employee.page.goto(`/${slug}/tasks`);
    await expect(employee.page.getByTestId("task-row")).toHaveCount(1);
    expect(await tasks(projectId)).toMatchObject([{ title: "Book the marquee", status: "TODO", assignee_email: employee.email }]);

    await closeAll(manager, employee);
  });
});

test.describe("what each role is offered", () => {
  test("a manager creates projects they lead and sees only projects they are on", async ({ page, browser }) => {
    test.slow();
    const { slug, manager, employee } = await team(page, browser, "Two Teams Ltd");
    const ownersProject = await createProject(page, slug, "Board Matters");

    await manager.page.goto(`/${slug}/projects`);
    await expect(manager.page.getByTestId("no-projects")).toBeVisible();
    await manager.page.goto(`/${slug}/projects/new`);
    // No choice of lead: a manager leads what they create.
    await expect(manager.page.getByTestId("project-form").getByLabel("Project lead")).toHaveCount(0);
    await expect(manager.page.getByTestId("lead-fixed")).toHaveText("You will be the project lead.");
    const own = await createProject(manager.page, slug, "Field Operations");
    expect(await project(slug, "Field Operations")).toMatchObject({ lead_email: manager.email });

    await manager.page.goto(`/${slug}/projects`);
    await expect(manager.page.getByTestId("project-row")).toHaveCount(1);
    await expect(manager.page.getByTestId("project-row")).toContainText("Field Operations");
    // The owner's project does not exist as far as the manager can tell.
    await manager.page.goto(`/${slug}/projects/${ownersProject}`);
    await expect(manager.page.getByRole("heading", { name: NOT_FOUND })).toBeVisible();
    expect(await manager.page.content()).not.toContain("Board Matters");
    // The owner sees both.
    await page.goto(`/${slug}/projects`);
    await expect(page.getByTestId("project-row")).toHaveCount(2);
    expect(own).toBeTruthy();

    await closeAll(manager, employee);
  });

  test("an employee sees their projects read-only, can update only their own tasks, and is told why elsewhere", async ({
    page,
    browser,
  }) => {
    test.slow();
    const { slug, manager, employee } = await team(page, browser, "Careful Hands");
    const projectId = await createProject(page, slug, "Inventory Count", { lead: "Mara Manager (Manager)" });
    const hidden = await createProject(page, slug, "Salary Review");
    await addToProject(page, slug, projectId, /Emil Employee/);
    await addTask(page, slug, projectId, "Count aisle one", { assignee: /Emil Employee/ });
    await addTask(page, slug, projectId, "Count aisle two", { assignee: /Mara Manager/ });

    await employee.page.goto(`/${slug}/projects`);
    await expect(employee.page.getByRole("link", { name: "New project" })).toHaveCount(0);
    await expect(employee.page.getByTestId("project-row")).toHaveCount(1);
    await employee.page.getByTestId("project-row").getByRole("link").click();

    // No management controls at all.
    await expect(employee.page.getByRole("heading", { level: 1 })).toContainText("Inventory Count");
    for (const name of ["Edit project", "Archive project", "Add to project", "Add task"]) {
      await expect(employee.page.getByRole("button", { name }).or(employee.page.getByRole("link", { name }))).toHaveCount(0);
    }
    await expect(employee.page.getByRole("button", { name: /^Remove / })).toHaveCount(0);
    // A status control on their own task only, without "Cancelled".
    await expect(employee.page.getByRole("button", { name: /Update status/ })).toHaveCount(1);
    const options = taskRowOf(employee.page, "Count aisle one").getByLabel("Status of Count aisle one", { exact: true }).locator("option");
    await expect(options).toHaveText(["To do", "In progress", "In review", "Done"]);
    await expect(taskRowOf(employee.page, "Count aisle two").getByRole("button")).toHaveCount(0);

    // Someone else's task: readable, with an explanation instead of controls.
    await taskRowOf(employee.page, "Count aisle two").getByRole("link", { name: "Count aisle two" }).click();
    await expect(employee.page).toHaveURL(/\/tasks\/[0-9a-f-]{36}$/);
    await expect(employee.page.getByTestId("task-read-only")).toBeVisible();
    await expect(employee.page.getByTestId("task-no-actions")).toContainText("Only the assignee and the project's managers");
    await expect(employee.page.getByTestId("task-form")).toHaveCount(0);

    // Pages that exist but are not for them say so; projects they are not on do not exist.
    await employee.page.goto(`/${slug}/projects/new`);
    await expect(employee.page.getByTestId("permission-denied")).toContainText("You cannot create projects");
    await employee.page.goto(`/${slug}/projects/${projectId}/edit`);
    await expect(employee.page.getByTestId("permission-denied")).toContainText("You cannot edit this project");
    for (const path of [`/${slug}/projects/${hidden}`, `/${slug}/projects/${hidden}/edit`, `/${slug}/projects/not-a-project`]) {
      await employee.page.goto(path);
      await expect(employee.page.getByRole("heading", { name: NOT_FOUND })).toBeVisible();
      expect(await employee.page.content()).not.toContain("Salary Review");
    }

    await closeAll(manager, employee);
  });
});

test.describe("forged requests", () => {
  test("an employee replaying a manager's requests changes nothing", async ({ page, browser }) => {
    test.slow();
    const { slug, manager, employee } = await team(page, browser, "Replay Proof Co");
    const projectId = await createProject(page, slug, "Guarded Project", { lead: "Mara Manager (Manager)" });
    await addToProject(page, slug, projectId, /Emil Employee/);
    await addTask(page, slug, projectId, "Guarded task", { assignee: /Mara Manager/ });
    const [target] = await tasks(projectId);
    const path = `/${slug}/projects/${projectId}`;
    const outsider = await newUser(browser, "Olga Outsider");
    await addMember(slug, outsider.email, "EMPLOYEE");
    const outsiderMember = await membership(slug, outsider.email);

    // The manager's genuine requests: create a task, change a status, add a member.
    await manager.page.goto(path);
    const createRequest = await captureAction(manager.page, path, async () => {
      const form = manager.page.getByTestId("task-form");
      await form.getByLabel("Title").fill("Captured task");
      await form.getByRole("button", { name: "Add task" }).click();
    });
    await expect(manager.page).toHaveURL(/notice=task-created$/);
    const statusRequest = await captureAction(manager.page, path, async () => {
      const row = taskRowOf(manager.page, "Captured task");
      await row.getByLabel("Status of Captured task", { exact: true }).selectOption("IN_PROGRESS");
      await row.getByRole("button", { name: /Update status/ }).click();
    });
    await expect(manager.page).toHaveURL(/notice=task-status-changed$/);
    const memberRequest = await captureAction(manager.page, path, async () => {
      const form = manager.page.getByTestId("add-project-member");
      await form.getByLabel("Person to add").selectOption(outsiderMember!.id);
      await form.getByRole("button", { name: "Add to project" }).click();
    });
    await expect(manager.page).toHaveURL(/notice=project-member-added$/);
    const before = { tasks: await tasks(projectId), members: await projectMembers(projectId) };

    // Replayed by the employee (on the project) and by the outsider's fresh session.
    for (const visitor of [employee, outsider]) {
      const responses = [
        await replayAction(visitor.context, createRequest, { title: "Forged task" }),
        await replayAction(visitor.context, statusRequest, { taskId: target!.id, status: "CANCELLED" }),
        await replayAction(visitor.context, memberRequest, { memberId: (await membership(slug, employee.email))!.id }),
      ];
      for (const response of responses) {
        expect(await response.text()).not.toMatch(/prisma|P20\d\d|project_members|SELECT /);
      }
    }
    expect(await tasks(projectId)).toEqual(before.tasks);
    expect(await projectMembers(projectId)).toEqual(before.members);

    // Control: the same replay with the manager's own session works.
    await replayAction(manager.context, createRequest, { title: "Legitimate replay" });
    expect((await tasks(projectId)).map((task) => task.title)).toContain("Legitimate replay");

    await closeAll(manager, employee, outsider);
  });

  test("another organization's projects and tasks cannot be reached by changing ids in a request", async ({ page, browser }) => {
    test.slow();
    const victim = await team(page, browser, "Victim Projects Inc");
    const victimProject = await createProject(page, victim.slug, "Victim Secret Project", { lead: "Mara Manager (Manager)" });
    await addTask(page, victim.slug, victimProject, "Victim secret task");
    const [victimTask] = await tasks(victimProject);
    const victimMember = await membership(victim.slug, victim.employee.email);

    const attacker = await newUser(browser, "Otto Attacker");
    const own = await createOrganization(attacker.page, "Attacker Projects");
    const ownProject = await createProject(attacker.page, own, "Attacker Project");
    await addTask(attacker.page, own, ownProject, "Attacker task");
    const path = `/${own}/projects/${ownProject}`;

    await attacker.page.goto(path);
    const statusRequest = await captureAction(attacker.page, path, async () => {
      const row = taskRowOf(attacker.page, "Attacker task");
      await row.getByLabel("Status of Attacker task", { exact: true }).selectOption("IN_PROGRESS");
      await row.getByRole("button", { name: /Update status/ }).click();
    });
    await expect(attacker.page).toHaveURL(/notice=task-status-changed$/);
    const createRequest = await captureAction(attacker.page, path, async () => {
      const form = attacker.page.getByTestId("task-form");
      await form.getByLabel("Title").fill("Second attacker task");
      await form.getByRole("button", { name: "Add task" }).click();
    });
    await expect(attacker.page).toHaveURL(/notice=task-created$/);
    const before = await tasks(victimProject);

    const responses = [
      // The victim's task through the attacker's own project.
      await replayAction(attacker.context, statusRequest, { taskId: victimTask!.id, status: "CANCELLED" }),
      // The victim's project id, keeping the attacker's organization.
      await replayAction(attacker.context, statusRequest, { projectId: victimProject, taskId: victimTask!.id, status: "CANCELLED" }),
      await replayAction(attacker.context, createRequest, { projectId: victimProject, title: "Planted task" }),
      // The victim's organization named in the form.
      await replayAction(attacker.context, createRequest, { orgSlug: victim.slug, projectId: victimProject, title: "Planted task" }),
      // Assigning the attacker's own task to a member of the victim.
      await replayAction(attacker.context, createRequest, { title: "Stolen assignee", assigneeMemberId: victimMember!.id }),
    ];
    for (const response of responses) {
      const body = await response.text();
      expect(body).not.toContain("Victim secret");
      expect(body).not.toContain("Victim Secret");
    }

    expect(await tasks(victimProject)).toEqual(before);
    expect((await tasks(ownProject)).map((task) => task.title)).not.toContain("Stolen assignee");
    const leaked = await sql(`SELECT 1 FROM tasks t JOIN organization_members m ON m.id = t.assignee_member_id WHERE t.organization_id <> m.organization_id`);
    expect(leaked).toEqual([]);

    // Navigating to the victim's URLs: a real 404 at organization level, nothing shown.
    for (const url of [`/${victim.slug}/projects`, `/${victim.slug}/projects/${victimProject}`, `/${victim.slug}/tasks`]) {
      expect((await attacker.page.request.get(url, { maxRedirects: 0 })).status(), url).toBe(404);
    }
    // And the victim's project id under the attacker's own organization is simply not found.
    await attacker.page.goto(`/${own}/projects/${victimProject}`);
    await expect(attacker.page.getByRole("heading", { name: NOT_FOUND })).toBeVisible();
    expect(await attacker.page.content()).not.toContain("Victim Secret Project");

    await closeAll(victim.manager, victim.employee, attacker);
  });

  test("a task cannot be assigned to someone who is not on the project, even by rewriting the form", async ({ page, browser }) => {
    const { slug, manager, employee } = await team(page, browser, "Assignment Rules");
    const projectId = await createProject(page, slug, "Tight Team");
    const notOnProject = await membership(slug, employee.email);
    const path = `/${slug}/projects/${projectId}`;

    await page.goto(path);
    // Only people on the project are offered.
    await expect(page.getByTestId("task-form").getByLabel("Assignee").locator("option")).toHaveText(["Unassigned", "Test User"]);
    const matcher = (url: URL) => url.pathname === path;
    await page.route(matcher, async (route) => {
      const body = route.request().postData();
      if (route.request().method() !== "POST" || !body) return route.continue();
      await route.continue({
        postData: body.replace(/(name="(?:_?\d+_)?assigneeMemberId"\r\n\r\n)[^\r]*/, `$1${notOnProject!.id}`),
      });
    });
    const form = page.getByTestId("task-form");
    await form.getByLabel("Title").fill("Assigned to an outsider");
    await form.getByRole("button", { name: "Add task" }).click();
    await expect(page.getByTestId("form-message")).toHaveText("Tasks can only be assigned to people on the project.");
    await page.unroute(matcher);

    expect(await tasks(projectId)).toEqual([]);
    // What was typed is still in the form.
    await expect(form.getByLabel("Title")).toHaveValue("Assigned to an outsider");
    await closeAll(manager, employee);
  });
});

test.describe("HTTP status of project and task pages", () => {
  test("a project or task the user may not see is a real 404, identical whether or not it exists", async ({ page, browser }) => {
    test.slow();
    const { slug, manager, employee } = await team(page, browser, "Status Check Ltd");
    const projectId = await createProject(page, slug, "Confidential Status Project");
    await addTask(page, slug, projectId, "Confidential status task");
    const [task] = await tasks(projectId);
    // Another organization, with a project and task of its own.
    const foreign = await newUser(browser, "Fiona Foreign");
    const foreignSlug = await createOrganization(foreign.page, "Foreign Status Org");
    const foreignProject = await createProject(foreign.page, foreignSlug, "Foreign Project");
    await addTask(foreign.page, foreignSlug, foreignProject, "Foreign task");
    const [foreignTask] = await tasks(foreignProject);
    const missing = "018f2b6c-7a10-7000-8000-00000000dead";

    // No redirects are followed: the status asserted is the one the server sent.
    const fetchPage = async (visitor: { page: Page }, path: string) => {
      const response = await visitor.page.request.get(path, { maxRedirects: 0 });
      return { status: response.status(), body: await response.text(), headers: response.headers() };
    };
    const base = `/${slug}/projects`;

    // The employee belongs to the organization but is not on the project.
    const reference = await fetchPage(employee, `${base}/${missing}`);
    expect(reference.status).toBe(404);
    const refused = [
      `${base}/${projectId}`, // exists, not theirs
      `${base}/${projectId}/edit`,
      `${base}/${projectId}/tasks/${task!.id}`,
      `${base}/${missing}/edit`,
      `${base}/${missing}/tasks/${task!.id}`,
      `${base}/${foreignProject}`, // another organization's, under their own
      `${base}/${foreignProject}/tasks/${foreignTask!.id}`,
      `${base}/not-a-project`,
      `${base}/${projectId.toUpperCase()}x`,
    ];
    for (const path of refused) {
      const response = await fetchPage(employee, path);
      expect(response.status, `GET ${path}`).toBe(404);
      expect(response.body).toContain(NOT_FOUND);
      expect(response.body).not.toContain("Confidential");
      expect(response.body).not.toContain("Foreign");
      // Nothing in the response sets a real project apart from a made-up one.
      expect(response.headers["content-type"]).toBe(reference.headers["content-type"]);
      expect(response.headers["cache-control"]).toBe(reference.headers["cache-control"]);
      expect(response.headers.location).toBeUndefined();
    }
    expect((await employee.page.request.head(`${base}/${projectId}`, { maxRedirects: 0 })).status()).toBe(404);
    // A browser navigation reports the same status, and shows the not-found page.
    const navigation = await employee.page.goto(`${base}/${projectId}`);
    expect(navigation?.status()).toBe(404);
    await expect(employee.page.getByRole("heading", { name: NOT_FOUND })).toBeVisible();
    // A manager who is not on the project is treated the same.
    expect((await fetchPage(manager, `${base}/${projectId}`)).status).toBe(404);

    // Pages that are theirs still answer 200.
    for (const path of [base, `${base}/new`, `/${slug}/tasks`]) {
      expect((await fetchPage(employee, path)).status, path).toBe(200);
    }

    // Once on the project: 200 for it and its task, still 404 for anything else.
    await addToProject(page, slug, projectId, /Emil Employee/);
    for (const path of [`${base}/${projectId}`, `${base}/${projectId}/edit`, `${base}/${projectId}/tasks/${task!.id}`]) {
      expect((await fetchPage(employee, path)).status, path).toBe(200);
    }
    for (const path of [
      `${base}/${projectId}/tasks/${missing}`,
      `${base}/${projectId}/tasks/${foreignTask!.id}`,
      `${base}/${projectId}/tasks/not-a-task`,
    ]) {
      expect((await fetchPage(employee, path)).status, path).toBe(404);
    }

    // The owner sees every project in the organization, and only in the organization.
    for (const path of [`${base}/${projectId}`, `${base}/${projectId}/tasks/${task!.id}`]) {
      expect((await fetchPage({ page }, path)).status, path).toBe(200);
    }
    expect((await fetchPage({ page }, `${base}/${foreignProject}`)).status).toBe(404);
    expect((await fetchPage({ page }, `/${foreignSlug}/projects/${foreignProject}`)).status).toBe(404);

    // Taken off the project again: 404 again, at once.
    const row = page.getByTestId("project-member-row").filter({ hasText: employee.email });
    await page.goto(`${base}/${projectId}`);
    await row.getByRole("button", { name: /^Remove Emil Employee/ }).click();
    await row.getByRole("button", { name: /Confirm removing/ }).click();
    await expect(page).toHaveURL(/notice=project-member-removed$/);
    expect((await fetchPage(employee, `${base}/${projectId}`)).status).toBe(404);

    // Signed out: sign-in for every one of these, existing or not.
    const anonymous = await browser.newContext();
    for (const path of [`${base}/${projectId}`, `${base}/${missing}`, `${base}/${projectId}/tasks/${task!.id}`]) {
      const response = await anonymous.request.get(path, { maxRedirects: 0 });
      expect(response.status(), `signed out ${path}`).toBe(307);
      expect(response.headers().location).toContain("/sign-in?next=");
    }
    await anonymous.close();
    await closeAll(manager, employee, foreign);
  });

  test("a forged request aimed at a project the user cannot see is answered 404 before any action runs", async ({ page, browser }) => {
    test.slow();
    const { slug, manager, employee } = await team(page, browser, "Action Status Ltd");
    const projectId = await createProject(page, slug, "Hidden From Employee");
    const openProject = await createProject(page, slug, "Open To Employee");
    await addToProject(page, slug, openProject, /Emil Employee/);
    await addTask(page, slug, openProject, "Employee task", { assignee: /Emil Employee/ });

    // A genuine action request by the employee, on the project they are on...
    const path = `/${slug}/projects/${openProject}`;
    await employee.page.goto(path);
    const request = await captureAction(employee.page, path, async () => {
      const row = taskRowOf(employee.page, "Employee task");
      await row.getByLabel("Status of Employee task", { exact: true }).selectOption("IN_PROGRESS");
      await row.getByRole("button", { name: /Update status/ }).click();
    });
    await expect(employee.page).toHaveURL(/notice=task-status-changed$/);

    // ...replayed at the URL of the project they are not on.
    const response = await replayAction(employee.context, request, { projectId }, `/${slug}/projects/${projectId}`);
    expect(response.status()).toBe(404);
    expect(await response.text()).not.toContain("Hidden From Employee");
    expect(await tasks(projectId)).toEqual([]);
    // The same for a project id that does not exist: the two are indistinguishable.
    const missing = "018f2b6c-7a10-7000-8000-00000000dead";
    const unknown = await replayAction(employee.context, request, { projectId: missing }, `/${slug}/projects/${missing}`);
    expect([unknown.status(), await unknown.text()]).toEqual([404, await response.text()]);
    // And the employee's own task was not touched by either replay.
    expect((await tasks(openProject))[0]).toMatchObject({ title: "Employee task", status: "IN_PROGRESS" });
    await closeAll(manager, employee);
  });
});

test.describe("page health", () => {
  test("project and task pages render without client-side errors, in dark mode on a phone", async ({ page, browser }) => {
    await registerAndVerify(page);
    const slug = await createOrganization(page, "Healthy Projects");
    const projectId = await createProject(page, slug, "A project with a deliberately long name to test wrapping on narrow screens");
    await addTask(page, slug, projectId, "A task with a fairly long title that should wrap rather than overflow the row", { priority: "URGENT" });
    const [task] = await tasks(projectId);

    const phone = await browser.newContext({ viewport: { width: 375, height: 740 }, colorScheme: "dark" });
    await phone.addCookies(await page.context().cookies());
    const phonePage = await phone.newPage();
    const errors: string[] = [];
    for (const target of [page, phonePage]) {
      target.on("pageerror", (error) => errors.push(error.message));
      target.on("console", (message) => {
        if (message.type() === "error") errors.push(message.text());
      });
    }

    const paths = [
      `/${slug}/projects`,
      `/${slug}/projects/new`,
      `/${slug}/projects/${projectId}`,
      `/${slug}/projects/${projectId}/edit`,
      `/${slug}/projects/${projectId}/tasks/${task!.id}`,
      `/${slug}/tasks`,
    ];
    for (const path of paths) {
      for (const target of [page, phonePage]) {
        await target.goto(path);
        await target.waitForLoadState("networkidle");
        await expect(target.getByRole("heading", { level: 1 })).toBeVisible();
      }
      // Nothing wider than the phone screen.
      expect(await phonePage.evaluate(() => document.documentElement.scrollWidth), path).toBeLessThanOrEqual(375);
    }
    // The section tab stays highlighted on nested pages.
    await expect(phonePage.getByRole("navigation", { name: "Organization" }).getByRole("link", { name: "My tasks" })).toHaveAttribute("aria-current", "page");
    await page.goto(`/${slug}/projects/${projectId}`);
    await expect(page.getByRole("navigation", { name: "Organization" }).getByRole("link", { name: "Projects" })).toHaveAttribute("aria-current", "page");

    expect(errors).toEqual([]);
    await phone.close();
  });
});
