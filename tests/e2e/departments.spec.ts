import type { Browser, Page } from "@playwright/test";

import { addMember, department, sql, workProfile } from "./support/database";
import { expect, registerAndVerify, test } from "./support/fixtures";
import { captureAction, createOrganization, newUser, NOT_FOUND, replayAction, type Visitor } from "./support/organizations";

/**
 * Employees and departments in the browser, against the production build:
 * the working flows for owners and admins, what managers and employees are
 * offered, and what none of them can do by forging requests.
 */

const MISSING = "018f2b6c-7a10-7000-8000-00000000dead";

/** An organization with an owner (the test's page), an admin, a manager and an employee. */
async function team(page: Page, browser: Browser, name: string) {
  const { email: ownerEmail } = await registerAndVerify(page);
  const slug = await createOrganization(page, name);
  // One after another: each sign-up hashes a password and sends mail, and
  // several tests start at once. Registering three users concurrently in each
  // of them overwhelms a small machine before any assertion runs.
  const admin = await newUser(browser, "Ada Admin");
  const manager = await newUser(browser, "Mara Manager");
  const employee = await newUser(browser, "Emil Employee");
  await addMember(slug, admin.email, "ADMIN");
  await addMember(slug, manager.email, "MANAGER");
  await addMember(slug, employee.email, "EMPLOYEE");
  return { slug, ownerEmail, admin, manager, employee };
}

const closeAll = async (...visitors: Visitor[]) => {
  for (const visitor of visitors) await visitor.context.close();
};

async function createDepartment(page: Page, slug: string, name: string, options: { manager?: RegExp; description?: string } = {}) {
  await page.goto(`/${slug}/departments`);
  const form = page.getByTestId("department-form");
  await form.getByLabel("Department name").fill(name);
  if (options.description) await form.getByLabel("Description").fill(options.description);
  if (options.manager) {
    const value = await form.getByLabel("Department manager").locator("option").filter({ hasText: options.manager }).first().getAttribute("value");
    await form.getByLabel("Department manager").selectOption(value!);
  }
  await form.getByRole("button", { name: "Create department" }).click();
  await expect(page).toHaveURL(/\/departments\/[0-9a-f-]{36}\?notice=department-created$/);
  return new URL(page.url()).pathname.split("/").pop()!;
}

/** Opens someone from the directory and saves their work profile. */
async function setProfile(page: Page, slug: string, email: string, profile: { jobTitle?: string; department?: string }) {
  await page.goto(`/${slug}/employees?q=${encodeURIComponent(email)}`);
  await page.getByTestId("employee-row").filter({ hasText: email }).getByRole("link").click();
  await expect(page).toHaveURL(/\/employees\/[0-9a-f-]{36}$/);
  const form = page.getByTestId("employee-profile-form");
  if (profile.jobTitle !== undefined) await form.getByLabel("Job title").fill(profile.jobTitle);
  if (profile.department !== undefined) await form.getByLabel("Department").selectOption({ label: profile.department });
  await form.getByRole("button", { name: "Save work profile" }).click();
  await expect(page).toHaveURL(/notice=employee-saved$/);
}

const employeeRow = (page: Page, email: string) => page.getByTestId("employee-row").filter({ hasText: email });
const card = (page: Page, name: string) => page.getByTestId("department-card").filter({ hasText: name });

test.describe("organizing people", () => {
  test("an owner sets up a department, names its manager and assigns people; the directory and the department agree", async ({
    page,
    browser,
  }) => {
    test.slow();
    const { slug, admin, manager, employee } = await team(page, browser, "Lakeside Group");

    // Empty state, then creation with a manager.
    await page.goto(`/${slug}/departments`);
    await expect(page.getByTestId("no-departments")).toContainText("No departments yet.");
    const id = await createDepartment(page, slug, "  Customer   Success ", { manager: /Mara Manager/, description: "Looks after customers." });

    await expect(page.getByText("Department created.").first()).toBeVisible();
    await expect(page.getByRole("heading", { level: 1 })).toContainText("Customer Success");
    await expect(page.getByTestId("department-description")).toHaveText("Looks after customers.");
    await expect(page.getByTestId("detail-manager")).toHaveText("Mara Manager");
    await expect(page.getByTestId("detail-headcount")).toHaveText("0");
    await expect(page.getByTestId("department-empty")).toBeVisible();
    expect(await department(slug, "Customer Success")).toMatchObject({ id, archived: false, manager_email: manager.email, headcount: 0 });

    // Assign people from the directory.
    await setProfile(page, slug, employee.email, { jobTitle: "Support Specialist", department: "Customer Success" });
    await expect(page.getByText("Work profile saved.").first()).toBeVisible();
    await expect(page.getByTestId("detail-job-title")).toHaveText("Support Specialist");
    await expect(page.getByTestId("detail-department")).toHaveText("Customer Success");
    await setProfile(page, slug, manager.email, { jobTitle: "Head of Success", department: "Customer Success" });
    await expect(page.getByTestId("detail-manages")).toHaveText("Customer Success");
    expect(await workProfile(slug, employee.email)).toMatchObject({ role: "EMPLOYEE", status: "ACTIVE", job_title: "Support Specialist", department: "Customer Success" });

    // The directory shows the same facts.
    await page.goto(`/${slug}/employees`);
    await expect(page.getByTestId("employee-count")).toHaveText("Showing 1–4 of 4");
    await expect(employeeRow(page, employee.email).getByTestId("employee-job-title")).toHaveText("Support Specialist");
    await expect(employeeRow(page, employee.email).getByTestId("employee-department")).toHaveText("Customer Success");
    await expect(employeeRow(page, employee.email)).toContainText("Employee");
    await expect(employeeRow(page, admin.email).getByTestId("employee-department")).toHaveText("No department");
    await expect(employeeRow(page, admin.email)).toContainText("Admin");

    // So does the department: real headcount, its people, their titles.
    await page.goto(`/${slug}/departments/${id}`);
    await expect(page.getByTestId("detail-headcount")).toHaveText("2");
    const rows = page.getByTestId("department-member-row");
    await expect(rows).toHaveCount(2);
    await expect(rows.filter({ hasText: manager.email })).toContainText("Head of Success");
    await expect(rows.filter({ hasText: manager.email })).toContainText("Manager");
    await expect(rows.filter({ hasText: employee.email })).toContainText("Support Specialist");
    await page.goto(`/${slug}/departments`);
    await expect(card(page, "Customer Success").getByTestId("department-headcount")).toHaveText("2");
    await expect(card(page, "Customer Success").getByTestId("department-manager")).toHaveText("Mara Manager");
    await expect(page.getByTestId("department-summary")).toHaveText("1 department, 2 active people assigned.");
    expect(await department(slug, "Customer Success")).toMatchObject({ headcount: 2 });

    await closeAll(admin, manager, employee);
  });

  test("names are unique whatever the case; editing renames and changes the manager", async ({ page, browser }) => {
    test.slow();
    const { slug, admin, manager, employee } = await team(page, browser, "Naming Rules Ltd");
    const id = await createDepartment(page, slug, "Finance");

    // The same name in another case is refused on the field, and what was typed is kept.
    await page.goto(`/${slug}/departments`);
    const form = page.getByTestId("department-form");
    await form.getByLabel("Department name").fill("FINANCE");
    await form.getByLabel("Description").fill("A second finance team");
    await form.getByRole("button", { name: "Create department" }).click();
    await expect(page.getByText("This organization already has a department with that name.")).toBeVisible();
    await expect(form.getByLabel("Department name")).toHaveValue("FINANCE");
    await expect(form.getByLabel("Description")).toHaveValue("A second finance team");
    await form.getByLabel("Department name").fill("   ");
    await form.getByRole("button", { name: "Create department" }).click();
    await expect(page.getByText("Enter a name.")).toBeVisible();
    expect(await sql(`SELECT 1 FROM departments d JOIN organizations o ON o.id = d.organization_id WHERE o.slug = $1`, [slug])).toHaveLength(1);

    // An admin edits it: new name, a manager.
    await admin.page.goto(`/${slug}/departments/${id}`);
    const edit = admin.page.getByTestId("department-form");
    await edit.getByLabel("Department name").fill("Finance & Accounts");
    const value = await edit.getByLabel("Department manager").locator("option").filter({ hasText: "Emil Employee" }).getAttribute("value");
    await edit.getByLabel("Department manager").selectOption(value!);
    await edit.getByRole("button", { name: "Save department" }).click();
    await expect(admin.page).toHaveURL(/notice=department-saved$/);
    await expect(admin.page.getByRole("heading", { level: 1 })).toContainText("Finance & Accounts");
    await expect(admin.page.getByTestId("detail-manager")).toHaveText("Emil Employee");
    expect(await department(slug, "Finance & Accounts")).toMatchObject({ manager_email: employee.email });

    // Being named manager changes nothing about what the employee may do.
    await employee.page.goto(`/${slug}/departments/${id}`);
    await expect(employee.page.getByTestId("detail-manager")).toHaveText("Emil Employee");
    await expect(employee.page.getByTestId("department-form")).toHaveCount(0);
    await expect(employee.page.getByTestId("department-lifecycle")).toHaveCount(0);
    await expect(employee.page.getByTestId("department-read-only")).toBeVisible();
    expect(await workProfile(slug, employee.email)).toMatchObject({ role: "EMPLOYEE" });

    await closeAll(admin, manager, employee);
  });

  test("search, filters and sorting narrow the directory and live in the address", async ({ page, browser }) => {
    test.slow();
    const { slug, admin, manager, employee } = await team(page, browser, "Directory Works");
    await createDepartment(page, slug, "Engineering");
    await createDepartment(page, slug, "Operations");
    await setProfile(page, slug, manager.email, { jobTitle: "Engineering Manager", department: "Engineering" });
    await setProfile(page, slug, employee.email, { jobTitle: "Engineer", department: "Engineering" });
    await setProfile(page, slug, admin.email, { jobTitle: "Operations Lead", department: "Operations" });

    await page.goto(`/${slug}/employees`);
    const filter = page.getByRole("search", { name: "Filter employees" });
    await expect(page.getByTestId("employee-row")).toHaveCount(4);

    await filter.getByLabel("Department").selectOption({ label: "Engineering" });
    await filter.getByRole("button", { name: "Apply" }).click();
    await expect(page).toHaveURL(/[?&]department=[0-9a-f-]{36}/);
    await expect(page.getByTestId("employee-row")).toHaveCount(2);

    await filter.getByLabel("Role").selectOption("MANAGER");
    await filter.getByRole("button", { name: "Apply" }).click();
    await expect(page.getByTestId("employee-row")).toHaveCount(1);
    await expect(page.getByTestId("employee-row")).toContainText(manager.email);

    await page.getByRole("link", { name: "Clear" }).click();
    await expect(page.getByTestId("employee-row")).toHaveCount(4);
    // Clearing really clears: the controls go back to "any", so the next search is not still filtered.
    await expect(filter.getByLabel("Department")).toHaveValue("");
    await expect(filter.getByLabel("Role")).toHaveValue("");

    // By name and by email, case-insensitively.
    await filter.getByLabel("Search by name or email").fill("ada ADMIN");
    await filter.getByRole("button", { name: "Apply" }).click();
    await expect(page.getByTestId("employee-row")).toHaveCount(1);
    await filter.getByLabel("Search by name or email").fill(employee.email.toUpperCase());
    await filter.getByRole("button", { name: "Apply" }).click();
    await expect(page.getByTestId("employee-row")).toContainText("Emil Employee");

    // "No department", and a search that matches nobody.
    await page.goto(`/${slug}/employees?department=none`);
    await expect(page.getByTestId("employee-row")).toHaveCount(1);
    await page.goto(`/${slug}/employees?q=nobody-at-all`);
    await expect(page.getByTestId("no-matching-employees")).toBeVisible();
    // Wildcards are text, and unknown values are ignored rather than passed on.
    await page.goto(`/${slug}/employees?q=%25`);
    await expect(page.getByTestId("no-matching-employees")).toBeVisible();
    await page.goto(`/${slug}/employees?role=SUPERADMIN&status=DELETED&sort=password:sideways&page=-3&department=%27%3B+DROP+TABLE+users`);
    await expect(page.getByTestId("employee-row")).toHaveCount(4);

    // Sorting.
    await page.goto(`/${slug}/employees?sort=name:desc`);
    const order = await page.getByTestId("employee-row").evaluateAll((rows) => rows.map((row) => row.querySelector("span.truncate")?.textContent ?? ""));
    expect(order).toHaveLength(4);
    expect(order).toEqual([...order].sort((a, b) => b.localeCompare(a, "en")));

    // Suspended people: visible to the owner with a status filter, never to an employee.
    await sql(`UPDATE organization_members m SET status = 'SUSPENDED' FROM users u WHERE u.id = m.user_id AND u.email = $1`, [admin.email]);
    await page.goto(`/${slug}/employees?status=SUSPENDED`);
    await expect(page.getByTestId("employee-row")).toHaveCount(1);
    await expect(page.getByTestId("employee-row")).toContainText("Suspended");
    await employee.page.goto(`/${slug}/employees?status=SUSPENDED`);
    await expect(employee.page.getByRole("search", { name: "Filter employees" }).getByLabel("Status")).toHaveCount(0);
    await expect(employee.page.getByTestId("employee-row")).toHaveCount(3);
    expect(await employee.page.content()).not.toContain(admin.email);

    await closeAll(admin, manager, employee);
  });

  test("archiving needs an empty department; restoring brings it back; an empty one can be deleted", async ({ page, browser }) => {
    test.slow();
    const { slug, admin, manager, employee } = await team(page, browser, "Lifecycle Co");
    const id = await createDepartment(page, slug, "Research", { manager: /Mara Manager/ });
    await createDepartment(page, slug, "Delivery");
    await setProfile(page, slug, employee.email, { department: "Research" });

    // Someone is assigned: both actions are unavailable, and the page says why.
    await page.goto(`/${slug}/departments/${id}`);
    await expect(page.getByTestId("department-not-empty")).toContainText("1 person is assigned");
    await expect(page.getByRole("button", { name: "Archive department" })).toBeDisabled();
    await expect(page.getByRole("button", { name: "Delete department" })).toBeDisabled();

    // Move them, then archive (with confirmation). The manager is cleared with it.
    await setProfile(page, slug, employee.email, { department: "Delivery" });
    await page.goto(`/${slug}/departments/${id}`);
    await page.getByRole("button", { name: "Archive department" }).click();
    await page.getByRole("button", { name: "Confirm archive" }).click();
    await expect(page).toHaveURL(/notice=department-archived$/);
    await expect(page.getByTestId("department-archived-badge")).toBeVisible();
    await expect(page.getByTestId("detail-manager")).toHaveText("None");
    await expect(page.getByTestId("department-form")).toHaveCount(0);
    expect(await department(slug, "Research")).toMatchObject({ archived: true, manager_email: null });

    // Out of the default list and out of the choices; in the archived list.
    await page.goto(`/${slug}/departments`);
    await expect(card(page, "Research")).toHaveCount(0);
    await page.goto(`/${slug}/departments?show=archived`);
    await expect(card(page, "Research")).toContainText("Archived");
    await page.goto(`/${slug}/employees?q=${encodeURIComponent(employee.email)}`);
    await employeeRow(page, employee.email).getByRole("link").click();
    await expect(page.getByTestId("employee-profile-form").getByLabel("Department").locator("option")).toHaveText(["No department", "Delivery"]);

    // Restore: usable again, still without a manager.
    await page.goto(`/${slug}/departments/${id}`);
    await page.getByRole("button", { name: "Restore department" }).click();
    await expect(page).toHaveURL(/notice=department-restored$/);
    await expect(page.getByTestId("department-form")).toBeVisible();
    expect(await department(slug, "Research")).toMatchObject({ archived: false, manager_email: null });

    // Delete the empty department, with confirmation and a way back out.
    await page.getByRole("button", { name: "Delete department" }).click();
    await page.getByRole("button", { name: "Cancel" }).click();
    await expect(page.getByRole("button", { name: "Confirm delete" })).toHaveCount(0);
    await page.getByRole("button", { name: "Delete department" }).click();
    await page.getByRole("button", { name: "Confirm delete" }).click();
    await expect(page).toHaveURL(new RegExp(`/${slug}/departments\\?notice=department-deleted$`));
    await expect(card(page, "Research")).toHaveCount(0);
    expect(await department(slug, "Research")).toBeUndefined();
    expect((await page.request.get(`/${slug}/departments/${id}`, { maxRedirects: 0 })).status()).toBe(404);

    await closeAll(admin, manager, employee);
  });

  test("suspending or removing someone on the Members page releases their departments; removal clears their profile", async ({
    page,
    browser,
  }) => {
    test.slow();
    const { slug, admin, manager, employee } = await team(page, browser, "Departures Inc");
    const id = await createDepartment(page, slug, "Field Team", { manager: /Mara Manager/ });
    await setProfile(page, slug, manager.email, { jobTitle: "Field Lead", department: "Field Team" });
    await setProfile(page, slug, employee.email, { jobTitle: "Field Agent", department: "Field Team" });

    // Suspend the department manager through the existing membership page.
    await page.goto(`/${slug}/members`);
    await page.getByTestId("member-row").filter({ hasText: manager.email }).getByRole("button", { name: "Suspend Mara Manager" }).click();
    await expect(page).toHaveURL(/notice=member-suspended$/);
    await page.goto(`/${slug}/departments/${id}`);
    await expect(page.getByTestId("detail-manager")).toHaveText("None");
    await expect(page.getByTestId("detail-headcount")).toHaveText("1");
    // Still assigned (shown as suspended to the owner), and they keep their title.
    await expect(page.getByTestId("department-member-row").filter({ hasText: manager.email })).toContainText("Suspended");
    expect(await workProfile(slug, manager.email)).toMatchObject({ status: "SUSPENDED", job_title: "Field Lead", department: "Field Team" });
    expect(await department(slug, "Field Team")).toMatchObject({ manager_email: null, headcount: 1 });
    // The suspended person cannot open any of it.
    expect((await manager.page.request.get(`/${slug}/employees`, { maxRedirects: 0 })).status()).toBe(404);
    expect((await manager.page.request.get(`/${slug}/departments/${id}`, { maxRedirects: 0 })).status()).toBe(404);

    // Reactivating does not make them manager again.
    await page.goto(`/${slug}/members`);
    await page.getByTestId("member-row").filter({ hasText: manager.email }).getByRole("button", { name: "Reactivate Mara Manager" }).click();
    await expect(page).toHaveURL(/notice=member-reactivated$/);
    expect(await department(slug, "Field Team")).toMatchObject({ manager_email: null, headcount: 2 });

    // Remove the employee: off the department, profile cleared, gone from the directory for others.
    const row = page.getByTestId("member-row").filter({ hasText: employee.email });
    await row.getByRole("button", { name: "Remove Emil Employee" }).click();
    await row.getByRole("button", { name: "Confirm removing Emil Employee" }).click();
    await expect(page).toHaveURL(/notice=member-removed$/);
    expect(await workProfile(slug, employee.email)).toMatchObject({ status: "REMOVED", job_title: null, department: null });
    await page.goto(`/${slug}/departments/${id}`);
    await expect(page.getByTestId("department-member-row")).toHaveCount(1);
    expect((await employee.page.request.get(`/${slug}/employees`, { maxRedirects: 0 })).status()).toBe(404);
    await admin.page.goto(`/${slug}/employees`);
    await expect(employeeRow(admin.page, employee.email)).toHaveCount(0);

    await closeAll(admin, manager, employee);
  });
});

test.describe("what each role is offered", () => {
  test("an admin manages departments and profiles; managers and employees read", async ({ page, browser }) => {
    test.slow();
    const { slug, ownerEmail, admin, manager, employee } = await team(page, browser, "Read And Write");
    const id = await createDepartment(admin.page, slug, "People Operations");
    await setProfile(admin.page, slug, employee.email, { jobTitle: "Coordinator", department: "People Operations" });
    // An admin may record the owner's title too: it grants nothing.
    await setProfile(admin.page, slug, ownerEmail, { jobTitle: "Founder" });
    expect(await workProfile(slug, ownerEmail)).toMatchObject({ job_title: "Founder", role: "OWNER" });
    expect(await workProfile(slug, employee.email)).toMatchObject({ job_title: "Coordinator", department: "People Operations", role: "EMPLOYEE" });

    for (const viewer of [manager, employee]) {
      // The directory and the department are readable...
      await viewer.page.goto(`/${slug}/employees`);
      await expect(viewer.page.getByTestId("employee-row")).toHaveCount(4);
      await expect(viewer.page.getByTestId("directory-read-only")).toBeVisible();
      await expect(viewer.page.getByRole("link", { name: "Manage membership" })).toHaveCount(0);
      await employeeRow(viewer.page, employee.email).getByRole("link").click();
      await expect(viewer.page.getByTestId("detail-job-title")).toHaveText("Coordinator");
      await expect(viewer.page.getByTestId("detail-department")).toHaveText("People Operations");
      // ...and there is nothing to edit, on anyone's page, their own included.
      await expect(viewer.page.getByTestId("employee-profile-form")).toHaveCount(0);
      await expect(viewer.page.getByTestId("profile-read-only")).toBeVisible();

      await viewer.page.goto(`/${slug}/departments`);
      await expect(card(viewer.page, "People Operations")).toBeVisible();
      await expect(viewer.page.getByTestId("department-form")).toHaveCount(0);
      await expect(viewer.page.getByTestId("departments-read-only")).toBeVisible();
      await viewer.page.goto(`/${slug}/departments/${id}`);
      await expect(viewer.page.getByTestId("detail-headcount")).toHaveText("1");
      for (const name of ["Save department", "Archive department", "Delete department", "Restore department"]) {
        await expect(viewer.page.getByRole("button", { name })).toHaveCount(0);
      }
    }
    // Nothing from the authentication tables reaches the directory: not in
    // what is rendered, and not in what the server sends for this URL
    // (markup and embedded data alike). A match is reported with its context.
    const sensitive = /.{0,60}(passwordHash|password_hash|\\?"password\\?"\s*:|session_token|sessionToken|email_verified|emailVerified|token_hash|tokenHash|\\?"userId\\?"|\\?"accountId\\?"|\$argon2).{0,60}/i;
    await employee.page.goto(`/${slug}/employees`);
    expect((await employee.page.getByTestId("employee-list").innerHTML()).match(sensitive)?.[0]).toBeUndefined();
    const raw = await (await employee.page.request.get(`/${slug}/employees`)).text();
    expect(raw).toContain(employee.email);
    expect(raw.match(sensitive)?.[0]).toBeUndefined();
    const detail = await (await employee.page.request.get(`/${slug}/employees/${(await workProfile(slug, admin.email))!.id}`)).text();
    expect(detail.match(sensitive)?.[0]).toBeUndefined();

    await closeAll(admin, manager, employee);
  });
});

test.describe("forged requests", () => {
  test("managers and employees replaying an admin's requests change nothing", async ({ page, browser }) => {
    test.slow();
    const { slug, admin, manager, employee } = await team(page, browser, "Replay Proof Org");
    const id = await createDepartment(page, slug, "Guarded");
    const target = await workProfile(slug, employee.email);
    const departmentsPath = `/${slug}/departments`;
    const departmentPath = `${departmentsPath}/${id}`;
    const employeePath = `/${slug}/employees/${target!.id}`;

    // The admin's genuine requests: create, edit, archive, and a profile edit.
    await admin.page.goto(departmentsPath);
    const createRequest = await captureAction(admin.page, departmentsPath, async () => {
      const form = admin.page.getByTestId("department-form");
      await form.getByLabel("Department name").fill("Captured Department");
      await form.getByRole("button", { name: "Create department" }).click();
    });
    await expect(admin.page).toHaveURL(/notice=department-created$/);
    await admin.page.goto(departmentPath);
    const editRequest = await captureAction(admin.page, departmentPath, async () => {
      const form = admin.page.getByTestId("department-form");
      await form.getByLabel("Description").fill("Edited by the admin");
      await form.getByRole("button", { name: "Save department" }).click();
    });
    await expect(admin.page).toHaveURL(/notice=department-saved$/);
    await admin.page.goto(employeePath);
    const profileRequest = await captureAction(admin.page, employeePath, async () => {
      const form = admin.page.getByTestId("employee-profile-form");
      await form.getByLabel("Job title").fill("Set by the admin");
      await form.getByRole("button", { name: "Save work profile" }).click();
    });
    await expect(admin.page).toHaveURL(/notice=employee-saved$/);
    await admin.page.goto(departmentPath);
    const archiveRequest = await captureAction(admin.page, departmentPath, async () => {
      await admin.page.getByRole("button", { name: "Archive department" }).click();
      await admin.page.getByRole("button", { name: "Confirm archive" }).click();
    });
    await expect(admin.page).toHaveURL(/notice=department-archived$/);
    await admin.page.getByRole("button", { name: "Restore department" }).click();
    await expect(admin.page).toHaveURL(/notice=department-restored$/);
    const before = { guarded: await department(slug, "Guarded"), profile: await workProfile(slug, employee.email) };

    for (const visitor of [manager, employee]) {
      const own = await workProfile(slug, visitor.email);
      const responses = [
        await replayAction(visitor.context, createRequest, { name: `Forged by ${visitor.name}` }),
        await replayAction(visitor.context, editRequest, { name: "Hijacked", managerMemberId: own!.id }),
        await replayAction(visitor.context, archiveRequest),
        // Someone else's profile, and their own.
        await replayAction(visitor.context, profileRequest, { jobTitle: "Chief Everything" }),
        await replayAction(visitor.context, profileRequest, { memberId: own!.id, jobTitle: "Chief Everything", departmentId: id }, `/${slug}/employees/${own!.id}`),
      ];
      for (const response of responses) expect(await response.text()).not.toMatch(/prisma|P20\d\d|organization_members|SELECT /);
      expect(await department(slug, `Forged by ${visitor.name}`)).toBeUndefined();
      expect(await workProfile(slug, visitor.email)).toMatchObject({ job_title: own!.job_title, department: own!.department, role: own!.role });
    }
    expect(await department(slug, "Guarded")).toEqual(before.guarded);
    expect(await workProfile(slug, employee.email)).toEqual(before.profile);

    // Control: the same replay with the admin's own session works.
    await replayAction(admin.context, createRequest, { name: "Legitimate Replay" });
    expect(await department(slug, "Legitimate Replay")).toBeDefined();

    await closeAll(admin, manager, employee);
  });

  test("a profile edit cannot carry a role, a status or another organization", async ({ page, browser }) => {
    test.slow();
    const { slug, admin, manager, employee } = await team(page, browser, "No Smuggling Ltd");
    const own = await workProfile(slug, admin.email);
    const path = `/${slug}/employees/${own!.id}`;

    // The admin edits their own profile; the request is rewritten on its way
    // out to add fields the form does not have.
    await admin.page.goto(path);
    let rewritten = 0;
    const matcher = (url: URL) => url.pathname === path;
    await admin.page.route(matcher, async (route) => {
      const body = route.request().postData();
      if (route.request().method() !== "POST" || !body) return route.continue();
      const part = /(--[^\r\n]+\r\n)Content-Disposition: form-data; name="((?:_?\d+_)?)jobTitle"\r\n\r\n/.exec(body);
      if (!part) return route.continue();
      const extra = ["role", "status", "organizationId"].map(
        (name, index) => `${part[1]}Content-Disposition: form-data; name="${part[2]}${name}"\r\n\r\n${["OWNER", "ACTIVE", MISSING][index]}\r\n`,
      );
      rewritten++;
      await route.continue({ postData: body.replace(part[0], `${extra.join("")}${part[0]}`) });
    });
    const form = admin.page.getByTestId("employee-profile-form");
    await form.getByLabel("Job title").fill("Self Appointed Owner");
    await form.getByRole("button", { name: "Save work profile" }).click();
    await expect(admin.page).toHaveURL(/notice=employee-saved$/);
    expect(rewritten).toBe(1);
    await admin.page.unroute(matcher);

    // The title was saved. Nothing else moved.
    expect(await workProfile(slug, admin.email)).toMatchObject({ role: "ADMIN", status: "ACTIVE", job_title: "Self Appointed Owner" });
    const owners = await sql(`SELECT 1 FROM organization_members m JOIN organizations o ON o.id = m.organization_id WHERE o.slug = $1 AND m.role = 'OWNER'`, [slug]);
    expect(owners).toHaveLength(1);

    await closeAll(admin, manager, employee);
  });

  test("another organization's departments and people cannot be reached by changing ids", async ({ page, browser }) => {
    test.slow();
    const victim = await team(page, browser, "Victim Structure Inc");
    const victimDepartment = await createDepartment(page, victim.slug, "Victim Secret Department");
    await setProfile(page, victim.slug, victim.employee.email, { jobTitle: "Victim Secret Title", department: "Victim Secret Department" });
    const victimMember = await workProfile(victim.slug, victim.employee.email);

    const attacker = await newUser(browser, "Otto Attacker");
    const own = await createOrganization(attacker.page, "Attacker Structure");
    const ownDepartment = await createDepartment(attacker.page, own, "Attacker Department");
    const ownMember = await workProfile(own, attacker.email);
    const employeePath = `/${own}/employees/${ownMember!.id}`;
    const departmentPath = `/${own}/departments/${ownDepartment}`;

    await attacker.page.goto(employeePath);
    const profileRequest = await captureAction(attacker.page, employeePath, async () => {
      const form = attacker.page.getByTestId("employee-profile-form");
      await form.getByLabel("Job title").fill("Attacker");
      await form.getByRole("button", { name: "Save work profile" }).click();
    });
    await expect(attacker.page).toHaveURL(/notice=employee-saved$/);
    await attacker.page.goto(departmentPath);
    const editRequest = await captureAction(attacker.page, departmentPath, async () => {
      const form = attacker.page.getByTestId("department-form");
      await form.getByLabel("Description").fill("Attacker's own");
      await form.getByRole("button", { name: "Save department" }).click();
    });
    await expect(attacker.page).toHaveURL(/notice=department-saved$/);
    const before = { department: await department(victim.slug, "Victim Secret Department"), profile: await workProfile(victim.slug, victim.employee.email) };

    const responses = [
      // Own member into the victim's department.
      await replayAction(attacker.context, profileRequest, { departmentId: victimDepartment }),
      // The victim's member, through the attacker's organization.
      await replayAction(attacker.context, profileRequest, { memberId: victimMember!.id, jobTitle: "Poached" }),
      // The victim's member as manager of the attacker's department.
      await replayAction(attacker.context, editRequest, { managerMemberId: victimMember!.id }),
      // The victim's department id, and the victim's organization named in the form.
      await replayAction(attacker.context, editRequest, { departmentId: victimDepartment, name: "Renamed By Attacker" }),
      await replayAction(attacker.context, editRequest, { orgSlug: victim.slug, departmentId: victimDepartment, name: "Renamed By Attacker" }),
    ];
    for (const response of responses) expect(await response.text()).not.toContain("Victim Secret");

    expect(await department(victim.slug, "Victim Secret Department")).toEqual(before.department);
    expect(await workProfile(victim.slug, victim.employee.email)).toEqual(before.profile);
    expect(await workProfile(own, attacker.email)).toMatchObject({ department: null });
    expect(await department(own, "Attacker Department")).toMatchObject({ manager_email: null });
    const crossed = await sql(`SELECT 1 FROM organization_members m JOIN departments d ON d.id = m.department_id WHERE d.organization_id <> m.organization_id`);
    expect(crossed).toEqual([]);

    await closeAll(victim.admin, victim.manager, victim.employee, attacker);
  });

  test("an archived department refuses an assignment sent straight to the server", async ({ page, browser }) => {
    test.slow();
    const { slug, admin, manager, employee } = await team(page, browser, "Archived Means Closed");
    const archived = await createDepartment(page, slug, "Closed Team");
    await createDepartment(page, slug, "Open Team");
    await page.goto(`/${slug}/departments/${archived}`);
    await page.getByRole("button", { name: "Archive department" }).click();
    await page.getByRole("button", { name: "Confirm archive" }).click();
    await expect(page).toHaveURL(/notice=department-archived$/);
    const target = await workProfile(slug, employee.email);
    const path = `/${slug}/employees/${target!.id}`;

    // The archived department is not offered; the request is rewritten to name it anyway.
    await page.goto(path);
    const matcher = (url: URL) => url.pathname === path;
    await page.route(matcher, async (route) => {
      const body = route.request().postData();
      if (route.request().method() !== "POST" || !body) return route.continue();
      await route.continue({ postData: body.replace(/(name="(?:_?\d+_)?departmentId"\r\n\r\n)[^\r]*/, `$1${archived}`) });
    });
    const form = page.getByTestId("employee-profile-form");
    await form.getByLabel("Department").selectOption({ label: "Open Team" });
    await form.getByRole("button", { name: "Save work profile" }).click();
    await expect(page.getByTestId("form-message")).toHaveText("This department is archived. Restore it to make changes or assign people to it.");
    await page.unroute(matcher);

    expect(await workProfile(slug, employee.email)).toMatchObject({ department: null });
    await closeAll(admin, manager, employee);
  });
});

test.describe("HTTP status of employee and department pages", () => {
  test("pages for things the user may not see are real 404s, identical whether or not the thing exists", async ({ page, browser }) => {
    test.slow();
    const { slug, admin, manager, employee } = await team(page, browser, "Status Structure Ltd");
    const id = await createDepartment(page, slug, "Confidential Status Department");
    const employeeMember = await workProfile(slug, employee.email);
    const adminMember = await workProfile(slug, admin.email);
    const foreign = await newUser(browser, "Fiona Foreign");
    const foreignSlug = await createOrganization(foreign.page, "Foreign Structure");
    const foreignDepartment = await createDepartment(foreign.page, foreignSlug, "Foreign Department");
    const foreignMember = await workProfile(foreignSlug, foreign.email);

    const fetchPage = async (visitor: { page: Page }, path: string) => {
      const response = await visitor.page.request.get(path, { maxRedirects: 0 });
      return { status: response.status(), body: await response.text(), headers: response.headers() };
    };

    // Everyone in the organization can read the directory and the departments.
    for (const visitor of [{ page }, admin, manager, employee]) {
      for (const path of [`/${slug}/employees`, `/${slug}/employees/${employeeMember!.id}`, `/${slug}/departments`, `/${slug}/departments/${id}`]) {
        expect((await fetchPage(visitor, path)).status, path).toBe(200);
      }
    }

    const reference = await fetchPage(employee, `/${slug}/departments/${MISSING}`);
    expect(reference.status).toBe(404);
    const refused = [
      `/${slug}/departments/${foreignDepartment}`, // another organization's, under their own
      `/${slug}/departments/not-a-department`,
      `/${slug}/departments/${MISSING}/anything`,
      `/${slug}/employees/${MISSING}`,
      `/${slug}/employees/${foreignMember!.id}`,
      `/${slug}/employees/not-a-member`,
      `/${foreignSlug}/employees`,
      `/${foreignSlug}/departments`,
      `/${foreignSlug}/departments/${foreignDepartment}`,
      `/${foreignSlug}/employees/${foreignMember!.id}`,
    ];
    for (const path of refused) {
      const response = await fetchPage(employee, path);
      expect(response.status, `GET ${path}`).toBe(404);
      expect(response.body).toContain(NOT_FOUND);
      expect(response.body).not.toContain("Foreign");
      expect(response.headers["content-type"]).toBe(reference.headers["content-type"]);
      expect(response.headers["cache-control"]).toBe(reference.headers["cache-control"]);
    }
    const navigation = await employee.page.goto(`/${slug}/departments/${foreignDepartment}`);
    expect(navigation?.status()).toBe(404);
    await expect(employee.page.getByRole("heading", { name: NOT_FOUND })).toBeVisible();
    // The foreign owner cannot see this organization's structure either.
    expect((await fetchPage(foreign, `/${slug}/departments/${id}`)).status).toBe(404);
    expect((await fetchPage(foreign, `/${slug}/employees/${employeeMember!.id}`)).status).toBe(404);

    // A suspended colleague: hidden from an employee (404), visible to the owner (200).
    await sql(`UPDATE organization_members SET status = 'SUSPENDED' WHERE id = $1`, [adminMember!.id]);
    expect((await fetchPage(employee, `/${slug}/employees/${adminMember!.id}`)).status).toBe(404);
    expect((await fetchPage({ page }, `/${slug}/employees/${adminMember!.id}`)).status).toBe(200);
    // And the suspended person themselves is out.
    expect((await fetchPage(admin, `/${slug}/employees`)).status).toBe(404);
    expect((await fetchPage(admin, `/${slug}/departments/${id}`)).status).toBe(404);

    // A forged action aimed at a department that is not theirs is answered 404 before anything runs.
    await page.goto(`/${slug}/departments/${id}`);
    const request = await captureAction(page, `/${slug}/departments/${id}`, async () => {
      const form = page.getByTestId("department-form");
      await form.getByLabel("Description").fill("Owner edit");
      await form.getByRole("button", { name: "Save department" }).click();
    });
    await expect(page).toHaveURL(/notice=department-saved$/);
    const forged = await replayAction(page.context(), request, { departmentId: foreignDepartment }, `/${slug}/departments/${foreignDepartment}`);
    expect(forged.status()).toBe(404);
    expect(await department(foreignSlug, "Foreign Department")).toMatchObject({ archived: false });

    // Signed out: sign-in for all of them, existing or not.
    const anonymous = await browser.newContext();
    for (const path of [`/${slug}/employees`, `/${slug}/employees/${employeeMember!.id}`, `/${slug}/departments/${id}`, `/${slug}/departments/${MISSING}`]) {
      const response = await anonymous.request.get(path, { maxRedirects: 0 });
      expect(response.status(), `signed out ${path}`).toBe(307);
      expect(response.headers().location).toContain("/sign-in?next=");
    }
    await anonymous.close();
    await closeAll(admin, manager, employee, foreign);
  });
});

test.describe("page health", () => {
  test("employee and department pages render without client-side errors, light and dark, on a phone", async ({ page, browser }) => {
    test.slow();
    const { slug, admin, manager, employee } = await team(page, browser, "Healthy Structure");
    const id = await createDepartment(page, slug, "A department with a deliberately long name to test wrapping", { manager: /Mara Manager/ });
    await setProfile(page, slug, employee.email, { jobTitle: "A fairly long job title that should wrap rather than overflow", department: "A department with a deliberately long name to test wrapping" });
    const member = await workProfile(slug, employee.email);

    const errors: string[] = [];
    const watch = (target: Page) => {
      target.on("pageerror", (error) => errors.push(error.message));
      target.on("console", (message) => {
        if (message.type() === "error") errors.push(message.text());
      });
    };
    const paths = [`/${slug}/employees`, `/${slug}/employees/${member!.id}`, `/${slug}/departments`, `/${slug}/departments/${id}`];

    for (const colorScheme of ["light", "dark"] as const) {
      const phone = await browser.newContext({ viewport: { width: 375, height: 740 }, colorScheme });
      await phone.addCookies(await page.context().cookies());
      const phonePage = await phone.newPage();
      watch(phonePage);
      for (const path of paths) {
        await phonePage.goto(path);
        await phonePage.waitForLoadState("networkidle");
        await expect(phonePage.getByRole("heading", { level: 1 })).toBeVisible();
        // Nothing wider than the phone screen.
        expect(await phonePage.evaluate(() => document.documentElement.scrollWidth), `${colorScheme} ${path}`).toBeLessThanOrEqual(375);
        // The theme follows the system setting.
        expect(await phonePage.evaluate(() => document.documentElement.style.colorScheme), `${colorScheme} ${path}`).toBe(colorScheme);
      }
      // Controls are reachable and usable at this width.
      await phonePage.goto(`/${slug}/employees`);
      await phonePage.getByRole("search", { name: "Filter employees" }).getByLabel("Role").selectOption("EMPLOYEE");
      await phonePage.getByRole("search", { name: "Filter employees" }).getByRole("button", { name: "Apply" }).click();
      await expect(phonePage.getByTestId("employee-row")).toHaveCount(1);
      await expect(phonePage.getByRole("navigation", { name: "Organization" }).getByRole("link", { name: "Employees" })).toHaveAttribute("aria-current", "page");
      await phone.close();
    }
    watch(page);
    for (const path of paths) {
      await page.goto(path);
      await page.waitForLoadState("networkidle");
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    }
    // Keyboard: tabbing from the filter's Apply button reaches the create form's
    // first field, and the focused field is visibly marked.
    await page.goto(`/${slug}/departments`);
    await page.getByRole("search", { name: "Filter departments" }).getByRole("button", { name: "Apply" }).focus();
    const name = page.getByTestId("department-form").getByLabel("Department name");
    for (let presses = 0; presses < 12 && !(await name.evaluate((element) => element === document.activeElement)); presses++) {
      await page.keyboard.press("Tab");
    }
    await expect(name).toBeFocused();
    const focus = await name.evaluate((element) => {
      const style = getComputedStyle(element);
      return { visible: element.matches(":focus-visible"), ring: style.boxShadow !== "none" || style.outlineStyle !== "none" };
    });
    expect(focus).toEqual({ visible: true, ring: true });

    expect(errors).toEqual([]);
    await closeAll(admin, manager, employee);
  });
});
