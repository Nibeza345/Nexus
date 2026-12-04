import type { Page } from "@playwright/test";

import { addMember, membership, sql } from "./support/database";
import { expect, registerAndVerify, signIn, test } from "./support/fixtures";
import { captureAction, createOrganization, newUser, newVisitor, replayAction } from "./support/organizations";

/**
 * Account settings and organization administration in the browser, against
 * the production build: what a person can change about themselves, how the
 * settings pages hang together, and what none of it lets anyone do to
 * somebody else.
 */

const LEAK = /prisma|postgres|SQLSTATE|stack|node_modules|password_hash|\btoken\b/i;

const shown = (page: Page, testId: string) => page.getByTestId(testId).filter({ visible: true });

async function userNamed(email: string) {
  const [row] = await sql<{ name: string; image: string | null; email: string; verified: boolean }>(
    `SELECT name, image, email, email_verified AS verified FROM users WHERE lower(email) = lower($1)`,
    [email],
  );
  return row!;
}

const sessionIds = async (email: string) =>
  (await sql<{ id: string }>(`SELECT s.id FROM sessions s JOIN users u ON u.id = s.user_id WHERE lower(u.email) = lower($1) ORDER BY s.id`, [email])).map((row) => row.id);

async function rename(page: Page, name: string) {
  await page.goto("/account");
  const form = shown(page, "profile-form");
  await form.getByLabel("Display name").fill(name);
  await form.getByRole("button", { name: "Save name" }).click();
}

test.describe("account settings", () => {
  test("a person changes their display name, and their colleagues see the new one", async ({ page, browser }) => {
    const { email } = await registerAndVerify(page);
    const slug = await createOrganization(page, "Renaming Ltd");
    const colleague = await newUser(browser, "Cora Colleague");
    await addMember(slug, colleague.email, "EMPLOYEE");

    await rename(page, "  Nicole   Renamed ");
    await expect(page).toHaveURL(/\/account\?notice=profile-saved$/);
    await expect(page.getByRole("status")).toHaveText("Your name has been updated.");
    await expect(shown(page, "account-name")).toHaveText("Nicole Renamed");
    await expect(shown(page, "profile-form").getByLabel("Display name")).toHaveValue("Nicole Renamed");
    expect(await userNamed(email)).toMatchObject({ name: "Nicole Renamed", image: null, verified: true });

    // The colleague sees it where members are listed. Nothing was cached under the old name.
    await colleague.page.goto(`/${slug}/members`);
    await expect(colleague.page.getByRole("main")).toContainText("Nicole Renamed");
    await expect(colleague.page.getByRole("main")).not.toContainText("Test User");

    // Markup in a name is text, here and for everyone else.
    await rename(page, "<b>Bold</b> <img src=x onerror=alert(1)>");
    await expect(page).toHaveURL(/notice=profile-saved$/);
    await expect(shown(page, "account-name")).toHaveText("<b>Bold</b> <img src=x onerror=alert(1)>");
    await colleague.page.goto(`/${slug}/members`);
    await expect(colleague.page.getByRole("main")).toContainText("<b>Bold</b> <img src=x onerror=alert(1)>");
    expect(await colleague.page.locator("main img[src='x']").count()).toBe(0);
    await colleague.context.close();
  });

  test("a name that is empty is refused with an explanation, and the old one is kept", async ({ page }) => {
    const { email } = await registerAndVerify(page);
    const before = await userNamed(email);

    for (const attempt of ["", "     "]) {
      await rename(page, attempt);
      await expect(shown(page, "profile-form").getByText("Enter your name.")).toBeVisible();
      await expect(page).toHaveURL(/\/account$/);
    }
    expect(await userNamed(email)).toEqual(before);
    // The field cannot hold more than the limit to begin with.
    await expect(shown(page, "profile-form").getByLabel("Display name")).toHaveAttribute("maxlength", "100");
  });

  test("the account page shows what is true: profile, security, devices, organizations and preferences", async ({ page, browser }) => {
    const { email } = await registerAndVerify(page);

    // Before joining anything.
    await expect(shown(page, "account-no-organizations")).toContainText("You do not belong to an organization yet.");
    const sections = shown(page, "account-sections").getByRole("link");
    await expect(sections).toHaveText(["Profile", "Security", "Devices", "Organizations", "Preferences"]);
    for (const id of ["profile", "security", "devices", "organizations", "preferences"]) {
      await expect(page.locator(`section#${id}`).getByRole("heading", { level: 2 })).toBeVisible();
    }

    // Only what exists is offered: the address is shown, not editable; there is no picture, no second factor.
    await expect(shown(page, "account-email")).toHaveText(email);
    await expect(shown(page, "email-fixed-note")).toContainText("cannot be changed here");
    await expect(page.locator("input[type=email], input[name=email], input[type=file]")).toHaveCount(0);
    const status = shown(page, "security-status").getByRole("listitem");
    await expect(status).toHaveCount(4);
    await expect(status.nth(0)).toContainText("Confirmed.");
    await expect(status.nth(2)).toContainText("Only this one.");
    await expect(status.nth(3)).toContainText("Two-step verification");
    await expect(status.nth(3)).toContainText("Not available in NEXUS");
    await expect(status.nth(3)).toHaveAttribute("data-ok", "false");
    await expect(page.getByRole("button", { name: /two-step|enable|recovery|single sign-on/i })).toHaveCount(0);

    // With memberships: one owned, one joined as an employee. Each with its role and its own links.
    const owned = await createOrganization(page, "Owned Org");
    const host = await newUser(browser, "Hana Host");
    const joined = await createOrganization(host.page, "Joined Org");
    await addMember(joined, email, "EMPLOYEE");
    await host.context.close();
    // A second device changes the security summary.
    const phone = await newVisitor(browser);
    await signIn(phone.page, email);
    await expect(phone.page).toHaveURL(/\/organizations$/);

    await page.goto("/account");
    const rows = shown(page, "account-organization");
    await expect(rows).toHaveCount(2);
    const ownedRow = rows.filter({ hasText: "Owned Org" });
    const joinedRow = rows.filter({ hasText: "Joined Org" });
    await expect(ownedRow).toContainText("Owner");
    await expect(joinedRow).toContainText("Employee");
    await expect(ownedRow.getByRole("link", { name: "Organization settings" })).toHaveAttribute("href", `/${owned}/settings`);
    await expect(joinedRow.getByRole("link", { name: "Notification preferences" })).toHaveAttribute("href", `/${joined}/notifications#preferences-heading`);
    await expect(shown(page, "security-status").getByRole("listitem").nth(2)).toContainText("This one and 1 other.");

    await joinedRow.getByRole("link", { name: "Notification preferences" }).click();
    await expect(page).toHaveURL(new RegExp(`/${joined}/notifications#preferences-heading$`));
    await expect(page.getByRole("heading", { name: "What you are notified about" }).filter({ visible: true })).toBeInViewport();
    await phone.context.close();
  });
});

test.describe("organization administration", () => {
  test("the settings pages share one navigation, and each role sees what it may use", async ({ page, browser }) => {
    await registerAndVerify(page);
    const slug = await createOrganization(page, "Navigable Inc");
    const employee = await newUser(browser, "Eli Employee");
    await addMember(slug, employee.email, "EMPLOYEE");

    await page.goto(`/${slug}/settings`);
    const nav = shown(page, "settings-nav");
    await expect(nav.getByRole("link")).toHaveText(["Organization", "Members and invitations", "Departments", "Your notifications", "Your account"]);
    await expect(nav.getByRole("link", { name: "Organization" })).toHaveAttribute("aria-current", "page");
    await expect(nav.locator("[aria-current=page]")).toHaveCount(1);
    // The profile: the permanent address and a real count.
    await expect(shown(page, "organization-address")).toContainText(`/${slug}`);
    await expect(shown(page, "organization-active-members")).toHaveText("2");
    await expect(shown(page, "slug-fixed-note")).toBeVisible();
    await expect(page.locator("input[name=slug]")).toHaveCount(0);

    await nav.getByRole("link", { name: "Members and invitations" }).click();
    await expect(page).toHaveURL(new RegExp(`/${slug}/members$`));
    const membersNav = shown(page, "settings-nav");
    await expect(membersNav.getByRole("link", { name: "Members and invitations" })).toHaveAttribute("aria-current", "page");
    await expect(membersNav.locator("[aria-current=page]")).toHaveCount(1);
    await membersNav.getByRole("link", { name: "Your account" }).click();
    await expect(page).toHaveURL(/\/account$/);

    // An employee gets the same map, but reads only.
    await employee.page.goto(`/${slug}/settings`);
    const theirs = shown(employee.page, "settings-nav");
    await expect(theirs.getByRole("link")).toHaveText(["Organization", "Members", "Departments", "Your notifications", "Your account"]);
    await expect(employee.page.getByRole("button", { name: "Save settings" })).toHaveCount(0);
    await expect(employee.page.getByLabel("Organization name")).toBeDisabled();
    await expect(employee.page.getByRole("heading", { name: "Transfer ownership" })).toHaveCount(0);
    await expect(employee.page.getByRole("heading", { name: "Delete organization" })).toHaveCount(0);
    await expect(shown(employee.page, "organization-profile")).toContainText("Employee");
    await theirs.getByRole("link", { name: "Members", exact: true }).click();
    await expect(employee.page).toHaveURL(new RegExp(`/${slug}/members$`));
    await expect(shown(employee.page, "invite-form")).toHaveCount(0);
    await employee.context.close();
  });

  test("handing over ownership is asked twice, and backing out changes nothing", async ({ page, browser }) => {
    const { email } = await registerAndVerify(page);
    const slug = await createOrganization(page, "Careful Handover");
    const successor = await newUser(browser, "Sam Successor");
    await addMember(slug, successor.email, "ADMIN");
    await successor.context.close();

    await page.goto(`/${slug}/settings`);
    let transfers = 0;
    page.on("request", (request) => {
      if (request.method() === "POST" && request.headers()["next-action"]) transfers += 1;
    });
    await page.getByLabel("New owner").selectOption({ label: "Sam Successor (Admin)" });
    await expect(shown(page, "transfer-confirmation")).toHaveCount(0);
    await page.getByRole("button", { name: "Transfer ownership", exact: true }).click();

    // Nothing has been sent yet: the first button only asks.
    const confirmation = shown(page, "transfer-confirmation");
    await expect(confirmation).toContainText("You will not be able to take ownership back yourself.");
    await expect(confirmation.getByRole("button", { name: "Yes, transfer ownership" })).toBeVisible();
    await confirmation.getByRole("button", { name: "Cancel" }).click();
    await expect(shown(page, "transfer-confirmation")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Transfer ownership", exact: true })).toBeVisible();
    expect(transfers).toBe(0);
    expect(await membership(slug, email)).toMatchObject({ role: "OWNER", status: "ACTIVE" });
    expect(await membership(slug, successor.email)).toMatchObject({ role: "ADMIN", status: "ACTIVE" });

    // Going through with it.
    await page.getByRole("button", { name: "Transfer ownership", exact: true }).click();
    await shown(page, "transfer-confirmation").getByRole("button", { name: "Yes, transfer ownership" }).click();
    await expect(page).toHaveURL(new RegExp(`/${slug}/settings\\?notice=ownership-transferred$`));
    expect(await membership(slug, email)).toMatchObject({ role: "ADMIN", status: "ACTIVE" });
    expect(await membership(slug, successor.email)).toMatchObject({ role: "OWNER", status: "ACTIVE" });
  });
});

test.describe("ownership needs a recent sign-in, by every route", () => {
  test("a session that is no longer recent cannot make anyone an owner, transfer ownership or delete the organization", async ({ page, browser }) => {
    const { email } = await registerAndVerify(page);
    const slug = await createOrganization(page, "Long Session Ltd");
    const accomplice = await newUser(browser, "Ada Accomplice");
    const bystander = await newUser(browser, "Ben Bystander");
    await addMember(slug, accomplice.email, "ADMIN");
    await addMember(slug, bystander.email, "EMPLOYEE");
    await bystander.context.close();

    // The owner's session, as it would be on a device left signed in since this morning.
    await sql(`UPDATE sessions s SET created_at = now() - interval '11 minutes' FROM users u WHERE u.id = s.user_id AND lower(u.email) = lower($1)`, [email]);
    const REAUTHENTICATE = "For your security, sign out and sign in again before doing this.";

    // Promoting someone to owner would give them everything a transfer does. It is refused the same way.
    await page.goto(`/${slug}/members`);
    const row = page.getByTestId("member-row").filter({ hasText: accomplice.email });
    const promote = await captureAction(page, `/${slug}/members`, async () => {
      await row.getByLabel("New role for Ada Accomplice").selectOption("OWNER");
      await row.getByRole("button", { name: "Change role of Ada Accomplice" }).click();
    });
    await expect(page.getByText(REAUTHENTICATE).filter({ visible: true })).toBeVisible();
    expect(await membership(slug, accomplice.email)).toMatchObject({ role: "ADMIN", status: "ACTIVE" });
    // Replayed directly, for the other member too: still refused.
    const bystanderId = (await sql<{ id: string }>(
      `SELECT m.id FROM organization_members m JOIN users u ON u.id = m.user_id JOIN organizations o ON o.id = m.organization_id WHERE o.slug = $1 AND lower(u.email) = lower($2)`,
      [slug, bystander.email],
    ))[0]!.id;
    await replayAction(page.context(), promote, { memberId: bystanderId });
    expect(await membership(slug, bystander.email)).toMatchObject({ role: "EMPLOYEE" });
    expect(await sql(`SELECT 1 FROM organization_members m JOIN organizations o ON o.id = m.organization_id WHERE o.slug = $1 AND m.role = 'OWNER'`, [slug])).toHaveLength(1);

    // An ordinary role change does not need a recent sign-in.
    await replayAction(page.context(), promote, { memberId: bystanderId, role: "MANAGER" });
    expect(await membership(slug, bystander.email)).toMatchObject({ role: "MANAGER" });

    // Transfer and deletion were already protected, and still are.
    await page.goto(`/${slug}/settings`);
    await page.getByLabel("New owner").selectOption({ label: "Ada Accomplice (Admin)" });
    await page.getByRole("button", { name: "Transfer ownership", exact: true }).click();
    await page.getByRole("button", { name: "Yes, transfer ownership" }).click();
    await expect(page.getByText(REAUTHENTICATE).filter({ visible: true })).toBeVisible();
    expect(await membership(slug, email)).toMatchObject({ role: "OWNER" });
    await page.getByLabel(/to confirm/).fill(slug);
    await page.getByRole("button", { name: "Delete organization" }).click();
    await expect(page.getByText(REAUTHENTICATE).filter({ visible: true })).toHaveCount(2);
    expect(await sql(`SELECT 1 FROM organizations WHERE slug = $1 AND deleted_at IS NULL`, [slug])).toHaveLength(1);

    // After signing in again, the promotion goes through.
    await page.goto("/account");
    await page.getByRole("button", { name: "Sign out", exact: true }).click();
    await expect(page).toHaveURL(/\/sign-in$/);
    await signIn(page, email);
    await expect(page).toHaveURL(/\/organizations$/);
    await page.goto(`/${slug}/members`);
    const again = page.getByTestId("member-row").filter({ hasText: accomplice.email });
    await again.getByLabel("New role for Ada Accomplice").selectOption("OWNER");
    await again.getByRole("button", { name: "Change role of Ada Accomplice" }).click();
    await expect(page).toHaveURL(/notice=role-changed$/);
    expect(await membership(slug, accomplice.email)).toMatchObject({ role: "OWNER", status: "ACTIVE" });
    await accomplice.context.close();
  });

  test("an organization's name is one line of plain text, whatever the request says", async ({ page }) => {
    await registerAndVerify(page);
    const slug = await createOrganization(page, "Plain Name Co");
    await page.goto(`/${slug}/settings`);
    const save = await captureAction(page, `/${slug}/settings`, async () => {
      await page.getByLabel("Organization name").fill("Plain Name Company");
      await page.getByRole("button", { name: "Save settings" }).click();
    });
    await expect(page).toHaveURL(/notice=settings-saved$/);

    // The form field cannot hold a line break; a forged request can try.
    const name = async () => (await sql<{ name: string }>(`SELECT name FROM organizations WHERE slug = $1`, [slug]))[0]!.name;
    expect(save.body).toContain("Plain Name Company");
    for (const injected of ["Acme\nBcc: victim@example.test", "Acme\u202eoC", "Acme\u2066Co"]) {
      const body = save.body.replace("Plain Name Company", injected);
      const response = await replayAction(page.context(), { ...save, body });
      expect(await response.text()).not.toMatch(LEAK);
      expect(await name()).toBe("Plain Name Company");
    }
  });
});

test.describe("what account settings cannot be made to do", () => {
  test("a replayed or hand-made profile request only ever reaches the sender's own name", async ({ page, browser }) => {
    const anna = await registerAndVerify(page);
    const boris = await newUser(browser, "Boris Bystander");
    const origin = new URL(page.url()).origin;

    await page.goto("/account");
    const request = await captureAction(page, "/account", async () => {
      await shown(page, "profile-form").getByLabel("Display name").fill("Anna Original");
      await shown(page, "profile-form").getByRole("button", { name: "Save name" }).click();
    });
    await expect(page).toHaveURL(/notice=profile-saved$/);

    // Boris replays Anna's request. There is no account in it to aim at: it renames Boris.
    await replayAction(boris.context, request, { name: "Replayed By Boris" });
    expect((await userNamed(anna.email)).name).toBe("Anna Original");
    expect((await userNamed(boris.email)).name).toBe("Replayed By Boris");

    // Nobody at all: nothing changes.
    const stranger = await newVisitor(browser);
    const anonymous = await replayAction(stranger.context, request, { name: "Nobody" });
    expect(await anonymous.text()).not.toMatch(LEAK);
    expect((await userNamed(anna.email)).name).toBe("Anna Original");
    // An invalid name, replayed past the form.
    await replayAction(boris.context, request, { name: "   " });
    expect((await userNamed(boris.email)).name).toBe("Replayed By Boris");

    // Straight to the auth endpoint, as Boris, with more than a name.
    const api = (body: unknown, from = origin) => boris.context.request.post("/api/auth/update-user", { data: body, headers: { origin: from } });
    const annaBefore = await userNamed(anna.email);
    for (const body of [
      { name: "Sneaky", image: "https://tracker.example/pixel.png" },
      { name: "Sneaky", email: anna.email },
      { name: "Sneaky", emailVerified: false },
      { image: "https://tracker.example/pixel.png" },
      { name: "x".repeat(101) },
      { name: "two\nlines" },
      {},
    ]) {
      const response = await api(body);
      expect(response.status(), JSON.stringify(body)).toBe(400);
      expect(await response.text()).not.toMatch(LEAK);
    }
    expect(await userNamed(boris.email)).toMatchObject({ name: "Replayed By Boris", image: null, verified: true });
    // From another site: refused even with a valid name.
    expect((await api({ name: "Cross Site" }, "https://evil.example")).status()).toBe(403);
    expect((await stranger.context.request.post("/api/auth/update-user", { data: { name: "Nobody" }, headers: { origin } })).status()).toBe(401);
    // A plain name is accepted, for Boris.
    expect((await api({ name: "Boris Direct" })).status()).toBe(200);
    expect((await userNamed(boris.email)).name).toBe("Boris Direct");
    expect(await userNamed(anna.email)).toEqual(annaBefore);

    // Operations NEXUS does not offer are not there to be called.
    for (const [path, body] of [
      ["/api/auth/change-email", { newEmail: "attacker@example.test" }],
      ["/api/auth/delete-user", {}],
    ] as const) {
      expect((await boris.context.request.post(path, { data: body, headers: { origin } })).status(), path).toBe(404);
    }
    expect(await userNamed(boris.email)).toMatchObject({ email: boris.email.toLowerCase(), name: "Boris Direct" });
    await boris.page.goto("/account");
    await expect(shown(boris.page, "account-email")).toHaveText(boris.email);

    await stranger.context.close();
    await boris.context.close();
  });

  test("signing a device out cannot be aimed at someone else's session", async ({ page, browser }) => {
    const anna = await registerAndVerify(page);
    const boris = await newUser(browser, "Boris Signed-In");
    // Anna signs in on a second device so that she has a device to sign out.
    const phone = await newVisitor(browser);
    await signIn(phone.page, anna.email);
    await expect(phone.page).toHaveURL(/\/organizations$/);
    const borisSessions = await sessionIds(boris.email);
    expect(borisSessions).toHaveLength(1);

    await page.goto("/account");
    const request = await captureAction(page, "/account", async () => {
      await shown(page, "device-list").getByRole("button", { name: /^Sign out / }).click();
    });
    await expect(page).toHaveURL(/notice=device-signed-out$/);
    expect(await sessionIds(anna.email)).toHaveLength(1);

    // The same request, naming Boris's session, a made-up one, and nonsense.
    for (const target of [borisSessions[0]!, "018f2b6c-7a10-7000-8000-00000000dead", "not-an-id", "' OR 1=1 --"]) {
      const response = await replayAction(page.context(), request, { sessionId: target });
      expect(await response.text()).not.toMatch(LEAK);
    }
    expect(await sessionIds(boris.email)).toEqual(borisSessions);
    expect(await sessionIds(anna.email)).toHaveLength(1);
    await boris.page.goto("/account");
    await expect(shown(boris.page, "account-email")).toHaveText(boris.email);
    // And "all other devices" is about Anna's devices only.
    await signIn(phone.page, anna.email);
    await expect(phone.page).toHaveURL(/\/organizations$/);
    expect(await sessionIds(anna.email)).toHaveLength(2);
    await page.goto("/account");
    await page.getByRole("button", { name: "Sign out all other devices" }).click();
    await expect(page).toHaveURL(/notice=devices-signed-out$/);
    expect(await sessionIds(boris.email)).toEqual(borisSessions);

    await phone.context.close();
    await boris.context.close();
  });
});

test.describe("page health", () => {
  test("account and settings pages work on a phone, in light and dark, without client-side errors", async ({ page, browser }) => {
    await registerAndVerify(page);
    const slug = await createOrganization(page, "Small Screen Co");
    const member = await newUser(browser, "Pia Phone");
    await addMember(slug, member.email, "MANAGER");
    await member.context.close();

    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => {
      if (message.type() === "error") errors.push(message.text());
    });

    await page.setViewportSize({ width: 360, height: 740 });
    for (const colorScheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme });
      for (const path of ["/account", `/${slug}/settings`, `/${slug}/members`]) {
        await page.goto(path);
        await page.waitForLoadState("networkidle");
        await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
        // The page itself never scrolls sideways; the navigation rows scroll within themselves.
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        expect(overflow, `${path} (${colorScheme})`).toBeLessThanOrEqual(0);
      }
    }
    // The settings navigation is reachable by keyboard, and its last link can be brought into view.
    const last = shown(page, "settings-nav").getByRole("link", { name: "Your account" });
    await last.focus();
    await expect(last).toBeFocused();
    await expect(last).toBeInViewport();

    expect(errors).toEqual([]);
  });
});
