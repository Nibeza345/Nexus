import { randomUUID } from "node:crypto";

import type { Browser, Page } from "@playwright/test";

import { addMember, membership, organization } from "./support/database";
import { expect, randomIp, registerAndVerify, signIn, test, uniqueEmail } from "./support/fixtures";

/**
 * Milestone 3 in the browser: organizations, tenant context and role-based
 * access, against a production build. A second member is added through the
 * database because invitations are the next milestone.
 */

const freshSlug = (prefix = "acme") => `${prefix}-${randomUUID().replaceAll("-", "").slice(0, 10)}`;

async function createOrganization(page: Page, name: string, slug = freshSlug()) {
  await page.goto("/organizations/new");
  await page.getByLabel("Organization name").fill(name);
  await page.getByLabel("Address").fill(slug);
  await page.getByRole("button", { name: "Create organization" }).click();
  await expect(page).toHaveURL(new RegExp(`/${slug}\\?notice=created$`));
  return slug;
}

/** A second signed-in user in their own browser context. */
async function newUser(browser: Browser, name: string) {
  const context = await browser.newContext({ extraHTTPHeaders: { "x-forwarded-for": randomIp() } });
  const page = await context.newPage();
  const email = uniqueEmail(name.toLowerCase().replaceAll(" ", "-"));
  await page.goto("/sign-up");
  await page.getByLabel("Full name").fill(name);
  await page.getByLabel("Work email").fill(email);
  await page.getByLabel("Password").fill("correct horse battery staple");
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page).toHaveURL(/\/verify-email\?sent=1$/);
  const { linkFrom, waitForEmail } = await import("./support/fixtures");
  await page.goto(linkFrom(await waitForEmail(email, /Confirm your email/)));
  await page.getByRole("button", { name: "Confirm my email" }).click();
  await expect(page).toHaveURL(/\/organizations\?notice=verified$/);
  return { context, page, email, name };
}

const memberRow = (page: Page, email: string) =>
  page.getByTestId("member-row").filter({ hasText: email });
const NOT_FOUND = "Page not found";

test.describe("creating and switching organizations", () => {
  test("a new user creates their first organization and becomes its owner", async ({ page }) => {
    const { email } = await registerAndVerify(page);
    await page.goto("/organizations");
    await expect(page.getByRole("heading", { name: "You are not in an organization yet" })).toBeVisible();

    await page.getByRole("link", { name: "Create an organization" }).click();
    await expect(page).toHaveURL(/\/organizations\/new$/);

    // The address follows the name until it is edited.
    await page.getByLabel("Organization name").fill("Kigali Coffee Co.");
    await expect(page.getByLabel("Address")).toHaveValue("kigali-coffee-co");
    const slug = freshSlug("kigali");
    await page.getByLabel("Address").fill(slug);
    await page.getByLabel("Organization name").fill("Kigali Coffee Company");
    await expect(page.getByLabel("Address")).toHaveValue(slug);
    await page.getByRole("button", { name: "Create organization" }).click();

    await expect(page).toHaveURL(new RegExp(`/${slug}\\?notice=created$`));
    await expect(page.getByRole("status")).toHaveText("Your organization is ready.");
    await expect(page.getByRole("heading", { level: 1, name: "Kigali Coffee Company" })).toBeVisible();
    await expect(page.getByText("Your role")).toContainText("Owner");
    // Live figures from the database: one active member, who is the owner.
    await expect(page.getByTestId("count-active")).toHaveText("1");
    await expect(page.getByTestId("count-OWNER")).toHaveText("1");
    await expect(page.getByTestId("count-EMPLOYEE")).toHaveText("0");

    expect(await membership(slug, email)).toMatchObject({ role: "OWNER", status: "ACTIVE" });
  });

  test("invalid, reserved and taken addresses are refused with a message on the field", async ({ page, browser }) => {
    await registerAndVerify(page);
    const other = await newUser(browser, "Existing Owner");
    const taken = await createOrganization(other.page, "Existing Org");
    await other.context.close();

    await page.goto("/organizations/new");
    const submit = async (slug: string) => {
      await page.getByLabel("Organization name").fill("My Org");
      await page.getByLabel("Address").fill(slug);
      await page.getByRole("button", { name: "Create organization" }).click();
    };

    await submit("Has Spaces");
    await expect(page.getByText(/Use 3 to 48 lowercase letters/)).toBeVisible();
    await submit("account");
    await expect(page.getByText("That address is reserved. Choose another.")).toBeVisible();
    await submit(taken);
    await expect(page.getByText("That address is already in use. Choose another.")).toBeVisible();
    await expect(page).toHaveURL(/\/organizations\/new$/);
    // The name is kept so the user only has to fix the address.
    await expect(page.getByLabel("Organization name")).toHaveValue("My Org");

    await page.goto("/organizations");
    await expect(page.getByRole("heading", { name: "You are not in an organization yet" })).toBeVisible();
  });

  test("a user with several organizations sees them all and can switch between them", async ({ page }) => {
    await registerAndVerify(page);
    const first = await createOrganization(page, "Alpha Works");
    const second = await createOrganization(page, "Beta Labs");

    await page.goto("/organizations");
    const list = page.getByTestId("organization-list").getByRole("listitem");
    await expect(list).toHaveCount(2);
    await expect(list.filter({ hasText: "Alpha Works" })).toContainText("Owner");

    await list.filter({ hasText: "Alpha Works" }).click();
    await expect(page).toHaveURL(new RegExp(`/${first}$`));
    await expect(page.getByRole("heading", { level: 1, name: "Alpha Works" })).toBeVisible();

    await page.getByRole("button", { name: "Switch organization" }).click();
    await page.getByRole("menuitem", { name: /Beta Labs/ }).click();
    await expect(page).toHaveURL(new RegExp(`/${second}$`));
    await expect(page.getByRole("heading", { level: 1, name: "Beta Labs" })).toBeVisible();
  });
});

test.describe("tenant context: who can see an organization", () => {
  test("one user holds a different role in each organization", async ({ page, browser }) => {
    const { email } = await registerAndVerify(page);
    const own = await createOrganization(page, "My Own Company");
    const other = await newUser(browser, "Other Owner");
    const theirs = await createOrganization(other.page, "Their Company");
    await addMember(theirs, email, "EMPLOYEE");
    await other.context.close();

    await page.goto("/organizations");
    const list = page.getByTestId("organization-list").getByRole("listitem");
    await expect(list.filter({ hasText: "My Own Company" })).toContainText("Owner");
    await expect(list.filter({ hasText: "Their Company" })).toContainText("Employee");

    // Owner here: can edit settings and delete.
    await page.goto(`/${own}/settings`);
    await expect(page.getByRole("button", { name: "Save settings" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Delete organization" })).toBeVisible();

    // Employee there: read-only, no ownership controls, no member management.
    await page.goto(`/${theirs}/settings`);
    await expect(page.getByTestId("settings-read-only")).toBeVisible();
    await expect(page.getByRole("button", { name: "Save settings" })).toHaveCount(0);
    await expect(page.getByLabel("Organization name")).toBeDisabled();
    await expect(page.getByRole("heading", { name: "Delete organization" })).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "Transfer ownership" })).toHaveCount(0);
    await page.goto(`/${theirs}/members`);
    await expect(page.getByRole("button", { name: /Suspend|Remove|Change role/ })).toHaveCount(0);
    await expect(page.getByText("Only owners and admins can manage members.")).toBeVisible();
  });

  test("an organization the user does not belong to looks exactly like one that does not exist", async ({
    page,
    browser,
  }) => {
    await registerAndVerify(page);
    const other = await newUser(browser, "Private Owner");
    const secret = await createOrganization(other.page, "Secret Holdings");
    await other.context.close();

    const view = async (path: string) => {
      await page.goto(path);
      await expect(page.getByRole("heading", { name: NOT_FOUND })).toBeVisible();
      return (await page.locator("main").last().innerText()).trim();
    };

    const real = await view(`/${secret}`);
    const fake = await view(`/${freshSlug("nonexistent")}`);
    expect(real).toBe(fake);
    expect(await page.content()).not.toContain("Secret Holdings");

    // Every page under it, too.
    for (const path of [`/${secret}/members`, `/${secret}/settings`]) {
      expect(await view(path)).toBe(fake);
      expect(await page.content()).not.toContain("Secret Holdings");
    }
  });

  test("a signed-out visitor is sent to sign-in whether or not the organization exists", async ({
    page,
    browser,
    request,
  }) => {
    await registerAndVerify(page);
    const slug = await createOrganization(page, "Visible Only To Members");
    const anonymous = await browser.newContext();
    const anonymousRequest = anonymous.request;

    const existing = await anonymousRequest.get(`/${slug}`, { maxRedirects: 0 });
    const missing = await anonymousRequest.get(`/${freshSlug("nope")}`, { maxRedirects: 0 });

    expect(existing.status()).toBe(307);
    expect(missing.status()).toBe(307);
    expect(existing.headers().location).toMatch(new RegExp(`/sign-in\\?next=%2F${slug}$`));
    expect(await existing.text()).not.toContain("Visible Only To Members");
    await anonymous.close();
    void request;
  });

  test("suspending a member cuts off their access at once; reactivating restores it", async ({ page, browser }) => {
    await registerAndVerify(page);
    const slug = await createOrganization(page, "Access Control Ltd");
    const member = await newUser(browser, "Sam Member");
    await addMember(slug, member.email, "EMPLOYEE");

    await member.page.goto(`/${slug}`);
    await expect(member.page.getByRole("heading", { level: 1, name: "Access Control Ltd" })).toBeVisible();

    await page.goto(`/${slug}/members`);
    await memberRow(page, member.email).getByRole("button", { name: "Suspend Sam Member" }).click();
    await expect(page).toHaveURL(new RegExp(`/${slug}/members\\?notice=member-suspended$`));
    await expect(memberRow(page, member.email)).toContainText("Suspended");

    // The suspended member's very next request is refused.
    await member.page.goto(`/${slug}`);
    await expect(member.page.getByRole("heading", { name: NOT_FOUND })).toBeVisible();
    await member.page.goto(`/${slug}/members`);
    await expect(member.page.getByRole("heading", { name: NOT_FOUND })).toBeVisible();
    await member.page.goto("/organizations");
    await expect(member.page.getByRole("heading", { name: "You are not in an organization yet" })).toBeVisible();

    await memberRow(page, member.email).getByRole("button", { name: "Reactivate Sam Member" }).click();
    await expect(page).toHaveURL(new RegExp(`/${slug}/members\\?notice=member-reactivated$`));
    await member.page.goto(`/${slug}`);
    await expect(member.page.getByRole("heading", { level: 1, name: "Access Control Ltd" })).toBeVisible();
    await member.context.close();
  });

  test("a removed member loses access and no longer appears to other employees", async ({ page, browser }) => {
    await registerAndVerify(page);
    const slug = await createOrganization(page, "Removal Co");
    const leaving = await newUser(browser, "Lee Leaving");
    const staying = await newUser(browser, "Stay Put");
    await addMember(slug, leaving.email, "EMPLOYEE");
    await addMember(slug, staying.email, "EMPLOYEE");

    await page.goto(`/${slug}/members`);
    const row = memberRow(page, leaving.email);
    await row.getByRole("button", { name: "Remove Lee Leaving" }).click();
    await row.getByRole("button", { name: "Confirm removing Lee Leaving" }).click();
    await expect(page).toHaveURL(new RegExp(`/${slug}/members\\?notice=member-removed$`));
    // The owner still sees the removed member, marked as such, with no controls.
    await expect(memberRow(page, leaving.email)).toContainText("Removed");
    await expect(memberRow(page, leaving.email).getByRole("button")).toHaveCount(0);

    await leaving.page.goto(`/${slug}`);
    await expect(leaving.page.getByRole("heading", { name: NOT_FOUND })).toBeVisible();
    // A fellow employee does not see removed members at all.
    await staying.page.goto(`/${slug}/members`);
    await expect(staying.page.getByTestId("member-row")).toHaveCount(2);
    await expect(memberRow(staying.page, leaving.email)).toHaveCount(0);
    await leaving.context.close();
    await staying.context.close();
  });
});

test.describe("role management", () => {
  test("an owner changes a member's role and the change is shown and stored", async ({ page, browser }) => {
    await registerAndVerify(page);
    const slug = await createOrganization(page, "Promotions Inc");
    const member = await newUser(browser, "Pat Promoted");
    await addMember(slug, member.email, "EMPLOYEE");
    await member.context.close();

    await page.goto(`/${slug}/members`);
    const row = memberRow(page, member.email);
    await expect(row.locator("[data-role]")).toHaveAttribute("data-role", "EMPLOYEE");
    // An owner may assign any role, including owner.
    await expect(row.getByLabel("New role for Pat Promoted").locator("option")).toHaveText([
      "New role…",
      "Owner",
      "Admin",
      "Manager",
    ]);
    // Nothing is preselected, so a stray click cannot promote anyone.
    await expect(row.getByLabel("New role for Pat Promoted")).toHaveValue("");
    await row.getByRole("button", { name: "Change role of Pat Promoted" }).click();
    await expect(page).toHaveURL(new RegExp(`/${slug}/members$`));
    expect(await membership(slug, member.email)).toMatchObject({ role: "EMPLOYEE" });

    await row.getByLabel("New role for Pat Promoted").selectOption("MANAGER");
    await row.getByRole("button", { name: "Change role of Pat Promoted" }).click();

    await expect(page).toHaveURL(new RegExp(`/${slug}/members\\?notice=role-changed$`));
    await expect(page.getByRole("status")).toHaveText("Role updated.");
    await expect(memberRow(page, member.email).locator("[data-role]")).toHaveAttribute("data-role", "MANAGER");
    expect(await membership(slug, member.email)).toMatchObject({ role: "MANAGER" });
  });

  test("the owner has no controls on their own row", async ({ page }) => {
    const { email } = await registerAndVerify(page);
    const slug = await createOrganization(page, "Solo Org");

    await page.goto(`/${slug}/members`);
    await expect(memberRow(page, email)).toContainText("You");
    await expect(memberRow(page, email).getByRole("button")).toHaveCount(0);
  });

  test("an admin can manage managers and employees only, and can assign only those roles", async ({
    page,
    browser,
  }) => {
    const { email: ownerEmail } = await registerAndVerify(page);
    const slug = await createOrganization(page, "Hierarchy Ltd");
    const admin = await newUser(browser, "Ada Admin");
    const otherAdmin = await newUser(browser, "Otto Admin");
    const manager = await newUser(browser, "Mia Manager");
    const employee = await newUser(browser, "Eli Employee");
    await addMember(slug, admin.email, "ADMIN");
    await addMember(slug, otherAdmin.email, "ADMIN");
    await addMember(slug, manager.email, "MANAGER");
    await addMember(slug, employee.email, "EMPLOYEE");
    for (const user of [otherAdmin, manager, employee]) await user.context.close();

    await admin.page.goto(`/${slug}/members`);
    // No controls for the owner, the other admin, or themselves.
    for (const email of [ownerEmail, otherAdmin.email, admin.email]) {
      await expect(memberRow(admin.page, email).getByRole("button")).toHaveCount(0);
      await expect(memberRow(admin.page, email).locator("select")).toHaveCount(0);
    }
    // Managers and employees: manageable, but only between those two roles.
    await expect(
      memberRow(admin.page, manager.email).getByLabel("New role for Mia Manager").locator("option"),
    ).toHaveText(["New role…", "Employee"]);
    await expect(
      memberRow(admin.page, employee.email).getByLabel("New role for Eli Employee").locator("option"),
    ).toHaveText(["New role…", "Manager"]);

    await memberRow(admin.page, employee.email).getByLabel("New role for Eli Employee").selectOption("MANAGER");
    await memberRow(admin.page, employee.email).getByRole("button", { name: "Change role of Eli Employee" }).click();
    await expect(admin.page).toHaveURL(new RegExp(`/${slug}/members\\?notice=role-changed$`));
    expect(await membership(slug, employee.email)).toMatchObject({ role: "MANAGER" });
    await admin.context.close();
  });

  test("an admin who tampers with the form cannot promote anyone to owner, touch the owner, or reach another organization", async ({
    page,
    browser,
  }) => {
    const { email: ownerEmail } = await registerAndVerify(page);
    const slug = await createOrganization(page, "Tamper Proof LLC");
    const admin = await newUser(browser, "Ada Admin");
    const employee = await newUser(browser, "Eli Employee");
    const adminMemberId = await addMember(slug, admin.email, "ADMIN");
    await addMember(slug, employee.email, "EMPLOYEE");
    const owner = await membership(slug, ownerEmail);
    // A second organization the admin has nothing to do with.
    const victimSlug = await createOrganization(page, "Unrelated Victim");
    const victimOwner = await membership(victimSlug, ownerEmail);
    await employee.context.close();

    /**
     * Submits the admin's legitimate "change role" form, but rewrites the
     * request on its way out, as an attacker with a proxy would. Editing the
     * page instead would be unreliable (React restores its own markup) and
     * is not how a real attack works: the server has to hold on its own.
     */
    const tamper = async (fields: { role?: string; memberId?: string; orgSlug?: string }) => {
      await admin.page.goto(`/${slug}/members`);
      let rewritten = 0;
      await admin.page.route(
        (url) => url.pathname === `/${slug}/members`,
        async (route) => {
          const request = route.request();
          let body = request.postData();
          if (request.method() !== "POST" || !body) return route.continue();
          for (const [name, value] of Object.entries(fields)) {
            // multipart field: name="_1_role"<CRLF><CRLF>VALUE<CRLF>
            const field = new RegExp(`(name="(?:_?\\d+_)?${name}"\\r\\n\\r\\n)[^\\r]*`);
            if (field.test(body)) {
              body = body.replace(field, `$1${value}`);
              rewritten++;
            }
          }
          await route.continue({ postData: body });
        },
      );
      // A legitimate choice, so the browser submits; the request is then rewritten.
      await memberRow(admin.page, employee.email).getByLabel("New role for Eli Employee").selectOption("MANAGER");
      await memberRow(admin.page, employee.email).getByRole("button", { name: /Change role/ }).click();
      await expect.poll(() => rewritten, "every forged field was sent").toBe(Object.keys(fields).length);
      await admin.page.unroute((url) => url.pathname === `/${slug}/members`);
    };
    const error = admin.page.getByTestId("member-action-error");

    // 1. Promote an employee to OWNER, then to ADMIN.
    for (const role of ["OWNER", "ADMIN"]) {
      await tamper({ role });
      await expect(error).toHaveText("Your role does not allow this.");
      expect(await membership(slug, employee.email)).toMatchObject({ role: "EMPLOYEE" });
    }
    // 2. Promote themselves.
    await tamper({ role: "OWNER", memberId: adminMemberId });
    await expect(error).toHaveText("You cannot do this to your own membership.");
    // 3. Demote the owner.
    await tamper({ role: "EMPLOYEE", memberId: owner!.id });
    await expect(error).toHaveText("Your role does not allow this.");
    // 4. A role that does not exist.
    await tamper({ role: "SUPERADMIN" });
    await expect(error).toHaveText("Check the details you entered and try again.");
    // 5. Aim at a member of another organization, keeping their own slug.
    await tamper({ role: "EMPLOYEE", memberId: victimOwner!.id });
    await expect(error).toHaveText("That member could not be found. They may have been removed.");
    // 6. Aim at another organization by changing the slug in the form.
    await tamper({ role: "EMPLOYEE", memberId: victimOwner!.id, orgSlug: victimSlug });
    await expect(admin.page.getByRole("heading", { name: NOT_FOUND })).toBeVisible();

    // Nothing moved, and no response ever carried internals.
    expect(await membership(slug, ownerEmail)).toMatchObject({ role: "OWNER", status: "ACTIVE" });
    expect(await membership(slug, admin.email)).toMatchObject({ role: "ADMIN" });
    expect(await membership(victimSlug, ownerEmail)).toMatchObject({ role: "OWNER", status: "ACTIVE" });
    expect(await admin.page.content()).not.toMatch(/prisma|P20\d\d|organization_members|SELECT /i);
    await admin.context.close();
  });
});

test.describe("organization settings", () => {
  test("an owner updates the settings; invalid input is reported on the field", async ({ page }) => {
    await registerAndVerify(page);
    const slug = await createOrganization(page, "Before Rename");

    await page.goto(`/${slug}/settings`);
    await page.getByLabel("Brand colour").fill("blue");
    await page.getByRole("button", { name: "Save settings" }).click();
    await expect(page.getByText("Use a colour like #4f46e5.")).toBeVisible();
    expect(await organization(slug)).toMatchObject({ name: "Before Rename", brand_color: null });

    await page.getByLabel("Organization name").fill("After Rename");
    await page.getByLabel("Brand colour").fill("#0F766E");
    await page.getByLabel("Currency").selectOption("RWF");
    await page.getByLabel("Time zone").selectOption("Africa/Kigali");
    await page.getByRole("button", { name: "Save settings" }).click();

    await expect(page).toHaveURL(new RegExp(`/${slug}/settings\\?notice=settings-saved$`));
    await expect(page.getByRole("status")).toHaveText("Settings saved.");
    expect(await organization(slug)).toEqual({
      name: "After Rename",
      currency: "RWF",
      brand_color: "#0f766e",
      deleted: false,
    });
    await page.goto(`/${slug}`);
    await expect(page.getByRole("heading", { level: 1, name: "After Rename" })).toBeVisible();
    await expect(page.getByText("Africa/Kigali")).toBeVisible();
  });

  test("an employee who re-enables the disabled form and submits it changes nothing", async ({ page, browser }) => {
    await registerAndVerify(page);
    const slug = await createOrganization(page, "Locked Settings");
    const employee = await newUser(browser, "Eve Employee");
    await addMember(slug, employee.email, "EMPLOYEE");

    await employee.page.goto(`/${slug}/settings`);
    // Let React finish hydrating first, or it would undo the edits below.
    await employee.page.waitForLoadState("networkidle");
    await employee.page.locator("form").filter({ has: employee.page.locator('input[name="name"]') }).evaluate((form) => {
      form.querySelector("fieldset")!.disabled = false;
      form.querySelector<HTMLInputElement>('input[name="name"]')!.value = "Hijacked";
      const button = document.createElement("button");
      button.type = "submit";
      button.textContent = "Forced save";
      form.append(button);
    });
    await employee.page.getByRole("button", { name: "Forced save" }).click();

    await expect(employee.page.getByTestId("form-message")).toHaveText("Your role does not allow this.");
    expect(await organization(slug)).toMatchObject({ name: "Locked Settings" });
    await employee.context.close();
  });
});

test.describe("ownership, leaving and deleting", () => {
  test("the only owner cannot leave", async ({ page }) => {
    await registerAndVerify(page);
    const slug = await createOrganization(page, "Lonely Owner Org");

    await page.goto(`/${slug}/settings`);
    await page.getByRole("button", { name: "Leave organization" }).click();
    await page.getByRole("button", { name: "Yes, leave this organization" }).click();

    await expect(page.getByTestId("form-message")).toHaveText(
      "An organization needs at least one active owner. Transfer ownership to someone else first.",
    );
    await page.goto(`/${slug}`);
    await expect(page.getByTestId("count-OWNER")).toHaveText("1");
  });

  test("an owner transfers ownership: the roles swap and the owner-only controls move with them", async ({
    page,
    browser,
  }) => {
    const { email: ownerEmail } = await registerAndVerify(page);
    const slug = await createOrganization(page, "Succession Plc");
    const successor = await newUser(browser, "Nia Next");
    await addMember(slug, successor.email, "MANAGER");

    await page.goto(`/${slug}/settings`);
    await page.getByLabel("New owner").selectOption({ label: "Nia Next (Manager)" });
    await page.getByRole("button", { name: "Transfer ownership", exact: true }).click();
    await page.getByRole("button", { name: "Yes, transfer ownership" }).click();

    await expect(page).toHaveURL(new RegExp(`/${slug}/settings\\?notice=ownership-transferred$`));
    await expect(page.getByRole("status")).toHaveText("Ownership transferred. You are now an admin.");
    expect(await membership(slug, ownerEmail)).toMatchObject({ role: "ADMIN", status: "ACTIVE" });
    expect(await membership(slug, successor.email)).toMatchObject({ role: "OWNER", status: "ACTIVE" });
    // The former owner keeps admin powers but not the owner-only sections.
    await expect(page.getByRole("button", { name: "Save settings" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Transfer ownership" })).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "Delete organization" })).toHaveCount(0);

    await successor.page.goto(`/${slug}/settings`);
    await expect(successor.page.getByRole("heading", { name: "Delete organization" })).toBeVisible();
    // And now the former owner can leave.
    await page.getByRole("button", { name: "Leave organization" }).click();
    await page.getByRole("button", { name: "Yes, leave this organization" }).click();
    await expect(page).toHaveURL(/\/organizations\?notice=left$/);
    await expect(page.getByRole("status")).toHaveText("You have left the organization.");
    await page.goto(`/${slug}`);
    await expect(page.getByRole("heading", { name: NOT_FOUND })).toBeVisible();
    await successor.context.close();
  });

  test("deleting needs the exact address; afterwards nobody can reach it and the address stays taken", async ({
    page,
    browser,
  }) => {
    await registerAndVerify(page);
    const slug = await createOrganization(page, "Short Lived Org");
    const member = await newUser(browser, "Mo Member");
    await addMember(slug, member.email, "EMPLOYEE");

    await page.goto(`/${slug}/settings`);
    await page.getByLabel(/to confirm/).fill("delete");
    await page.getByRole("button", { name: "Delete organization" }).click();
    await expect(page.getByTestId("form-message")).toHaveText(
      "The text you typed does not match the organization's address.",
    );
    expect(await organization(slug)).toMatchObject({ deleted: false });

    await page.getByLabel(/to confirm/).fill(slug);
    await page.getByRole("button", { name: "Delete organization" }).click();
    await expect(page).toHaveURL(/\/organizations\?notice=organization-deleted$/);
    await expect(page.getByRole("status")).toHaveText("The organization has been deleted.");
    await expect(page.getByRole("heading", { name: "You are not in an organization yet" })).toBeVisible();

    // Gone for the owner and for the member, on every page.
    for (const viewer of [page, member.page]) {
      for (const path of [`/${slug}`, `/${slug}/members`, `/${slug}/settings`]) {
        await viewer.goto(path);
        await expect(viewer.getByRole("heading", { name: NOT_FOUND })).toBeVisible();
      }
    }
    // Soft delete: the row and its memberships are still there.
    expect(await organization(slug)).toMatchObject({ deleted: true, name: "Short Lived Org" });
    expect(await membership(slug, member.email)).toMatchObject({ role: "EMPLOYEE", status: "ACTIVE" });

    // The address cannot be claimed by anyone else.
    await member.page.goto("/organizations/new");
    await member.page.getByLabel("Organization name").fill("Squatter");
    await member.page.getByLabel("Address").fill(slug);
    await member.page.getByRole("button", { name: "Create organization" }).click();
    await expect(member.page.getByText("That address is already in use. Choose another.")).toBeVisible();
    await member.context.close();
  });
});

test.describe("page health", () => {
  test("organization pages render without client-side errors", async ({ page, browser }) => {
    await registerAndVerify(page);
    const slug = await createOrganization(page, "Healthy Org");
    const member = await newUser(browser, "Hal Healthy");
    await addMember(slug, member.email, "EMPLOYEE");
    await member.context.close();

    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => {
      if (message.type() === "error") errors.push(message.text());
    });

    for (const path of ["/organizations", "/organizations/new", `/${slug}`, `/${slug}/members`, `/${slug}/settings`]) {
      await page.goto(path);
      await page.waitForLoadState("networkidle");
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    }

    // No hydration mismatches, no failed requests, no thrown errors.
    expect(errors).toEqual([]);
  });
});

test.describe("signing in with organizations", () => {
  test("after signing in, a user lands on their organizations and returns to a deep link when asked", async ({
    page,
  }) => {
    const { email } = await registerAndVerify(page);
    const slug = await createOrganization(page, "Deep Link Org");
    await page.goto("/account");
    await page.getByRole("button", { name: "Sign out" }).click();
    await expect(page).toHaveURL(/\/sign-in$/);

    await page.goto(`/${slug}/members`);
    await expect(page).toHaveURL(new RegExp(`/sign-in\\?next=%2F${slug}%2Fmembers$`));
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password").fill("correct horse battery staple");
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page).toHaveURL(new RegExp(`/${slug}/members$`));
    await expect(page.getByRole("heading", { level: 1, name: "Members" })).toBeVisible();

    await page.goto("/account");
    await page.getByRole("button", { name: "Sign out" }).click();
    await signIn(page, email);
    await expect(page).toHaveURL(/\/organizations$/);
    await expect(page.getByTestId("organization-list")).toContainText("Deep Link Org");
  });
});
