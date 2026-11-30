import { createHash } from "node:crypto";

import type { Page } from "@playwright/test";

import { activity, addMember, invitations, membership, organization, sql } from "./support/database";
import { emailCount, expect, registerAndVerify, test, uniqueEmail } from "./support/fixtures";
import {
  becomeUser,
  captureAction,
  createOrganization,
  invitationLinks,
  inviteAndGetLink,
  newUser,
  newVisitor,
  registerIn,
  replayAction,
  sendInvitation,
} from "./support/organizations";

/**
 * Milestone 4 in the browser, against the production build: inviting,
 * accepting, and every way of misusing an invitation that can be attempted
 * from outside the server.
 */

const INVALID = "This invitation is not valid";
const NO_LONGER_VALID = "This invitation is no longer valid. Ask for a new one.";
const NOT_ALLOWED = "Your role does not allow this.";

const tokenOf = (link: string) => new URL(link, "http://localhost").searchParams.get("token")!;
const hashOf = (token: string) => createHash("sha256").update(token).digest("hex");
const invitationRow = (page: Page, email: string) => page.getByTestId("invitation-row").filter({ hasText: email });
const backdateLastSend = (slug: string, email: string) =>
  sql(
    `UPDATE invitations i SET last_sent_at = now() - interval '2 minutes'
       FROM organizations o WHERE o.id = i.organization_id AND o.slug = $1 AND i.email = $2`,
    [slug, email],
  );

test.describe("inviting and joining", () => {
  test("an owner invites someone new, who creates an account and joins with the invited role", async ({
    page,
    browser,
  }) => {
    test.slow();
    await registerAndVerify(page);
    const slug = await createOrganization(page, "Kigali Coffee Co");
    const email = uniqueEmail("newcomer");

    // The owner may invite every role except owner.
    await page.goto(`/${slug}/members`);
    await expect(page.getByTestId("no-invitations")).toBeVisible();
    const options = page.getByTestId("invite-form").getByLabel("Role").locator("option:not([disabled])");
    await expect(options).toHaveText(["Admin", "Manager", "Employee"]);

    const link = await inviteAndGetLink(page, slug, email.toUpperCase(), "MANAGER");
    await expect(page.getByRole("status")).toHaveText("Invitation sent.");
    await expect(invitationRow(page, email)).toContainText("Manager");
    await expect(invitationRow(page, email)).toContainText("Sent 1 of 5 times");
    expect(link).toMatch(/^\/invite\?token=[A-Za-z0-9_-]{43}$/);

    // Stored: one pending invitation, by hash only.
    const [stored] = await invitations(slug, email);
    expect(stored).toMatchObject({ role: "MANAGER", status: "PENDING", send_count: 1, token_hash: hashOf(tokenOf(link)) });

    // The recipient opens the link signed out: a description and a choice, nothing more.
    const invitee = await newVisitor(browser);
    await invitee.page.goto(link);
    await expect(invitee.page.getByRole("heading", { name: "Join Kigali Coffee Co" })).toBeVisible();
    await expect(invitee.page.getByTestId("invitation-role")).toHaveText("Manager");
    await expect(invitee.page.getByTestId("invitation-signed-out")).toBeVisible();
    await expect(invitee.page.getByRole("button", { name: "Accept invitation" })).toHaveCount(0);
    // The full address is not shown to whoever holds the link.
    expect(await invitee.page.content()).not.toContain(email);

    // They create an account with the invited address, then open the link again.
    await registerIn(invitee.page, "Nadia Newcomer", email);
    await invitee.page.goto(link);
    expect((await invitations(slug, email))[0]!.status).toBe("PENDING");
    expect(await membership(slug, email)).toBeUndefined();

    await invitee.page.getByRole("button", { name: "Accept invitation" }).click();
    await expect(invitee.page).toHaveURL(new RegExp(`/${slug}\\?notice=joined$`));
    await expect(invitee.page.getByRole("status")).toHaveText("You have joined the organization.");
    await expect(invitee.page.getByText("Your role")).toContainText("Manager");
    expect(await membership(slug, email)).toMatchObject({ role: "MANAGER", status: "ACTIVE" });
    expect((await invitations(slug, email))[0]!.status).toBe("ACCEPTED");

    // The owner sees a member, not an invitation. The link is spent.
    await page.goto(`/${slug}/members`);
    await expect(page.getByTestId("member-row").filter({ hasText: email })).toContainText("Manager");
    await expect(invitationRow(page, email)).toHaveCount(0);
    await invitee.page.goto(link);
    await expect(invitee.page.getByRole("heading", { name: INVALID })).toBeVisible();

    // The audit trail has the events and none of the secrets.
    const trail = JSON.stringify([
      ...(await activity(slug, "invitation.created")),
      ...(await activity(slug, "invitation.accepted")),
    ]);
    expect(trail).toContain('"outcome":"joined"');
    for (const secret of [tokenOf(link), stored!.token_hash, email]) expect(trail).not.toContain(secret);
    await invitee.context.close();
  });

  test("an existing user signs in from the invitation and returns to it to accept", async ({ page, browser }) => {
    await registerAndVerify(page);
    const slug = await createOrganization(page, "Return Trip Ltd");
    const invitee = await newUser(browser, "Rita Returning");
    const link = await inviteAndGetLink(page, slug, invitee.email, "EMPLOYEE");

    // Signed out, on another device.
    const device = await newVisitor(browser);
    await device.page.goto(link);
    await device.page.getByRole("link", { name: "Sign in to accept" }).click();
    await device.page.getByLabel("Email").fill(invitee.email);
    await device.page.getByLabel("Password").fill("correct horse battery staple");
    await device.page.getByRole("button", { name: "Sign in" }).click();

    // Back on the invitation, which still waits for an explicit choice.
    await expect(device.page).toHaveURL(new RegExp(`/invite\\?token=${tokenOf(link)}$`));
    expect(await membership(slug, invitee.email)).toBeUndefined();
    await device.page.getByRole("button", { name: "Accept invitation" }).click();
    await expect(device.page).toHaveURL(new RegExp(`/${slug}\\?notice=joined$`));
    expect(await membership(slug, invitee.email)).toMatchObject({ role: "EMPLOYEE", status: "ACTIVE" });
    await device.context.close();
    await invitee.context.close();
  });

  test("declining closes the invitation without an account", async ({ page, browser }) => {
    await registerAndVerify(page);
    const slug = await createOrganization(page, "No Thanks Inc");
    const email = uniqueEmail("decliner");
    const link = await inviteAndGetLink(page, slug, email, "EMPLOYEE");

    const visitor = await newVisitor(browser);
    await visitor.page.goto(link);
    await visitor.page.getByRole("button", { name: "Decline" }).click();
    await expect(visitor.page.getByRole("heading", { name: "Invitation declined" })).toBeVisible();

    expect((await invitations(slug, email))[0]!.status).toBe("DECLINED");
    await visitor.page.goto(link);
    await expect(visitor.page.getByRole("heading", { name: INVALID })).toBeVisible();
    await visitor.context.close();
  });
});

test.describe("opening a link is not accepting it", () => {
  test("GET and HEAD from scanners, signed out or signed in as the recipient, change nothing", async ({
    page,
    browser,
  }) => {
    await registerAndVerify(page);
    const slug = await createOrganization(page, "Scanner Proof Org");
    const invitee = await newUser(browser, "Sam Scanned");
    const link = await inviteAndGetLink(page, slug, invitee.email, "ADMIN");
    const before = await invitations(slug, invitee.email);
    const scanner = await browser.newContext();

    // A mail gateway fetching the link, repeatedly, with and without the
    // recipient's own session (a browser extension or prefetcher would have it).
    for (const client of [scanner.request, invitee.page.request]) {
      for (let pass = 0; pass < 3; pass++) {
        const get = await client.get(link, { maxRedirects: 0 });
        const head = await client.head(link, { maxRedirects: 0 });
        expect([get.status(), head.status()]).toEqual([200, 200]);
        expect(get.headers()["referrer-policy"]).toBe("no-referrer");
      }
    }
    // Plain POSTs that are not the page's own action do nothing either.
    await scanner.request.post(link, { maxRedirects: 0, failOnStatusCode: false });
    await invitee.page.request.post(link, { form: { token: tokenOf(link) }, maxRedirects: 0, failOnStatusCode: false });
    // And a real browser navigation by the signed-in recipient.
    await invitee.page.goto(link);
    await invitee.page.waitForLoadState("networkidle");
    await expect(invitee.page.getByRole("button", { name: "Accept invitation" })).toBeVisible();

    expect(await invitations(slug, invitee.email)).toEqual(before);
    expect(await membership(slug, invitee.email)).toBeUndefined();
    expect(await activity(slug, "invitation.accepted")).toEqual([]);

    // Only the explicit action joins.
    await invitee.page.getByRole("button", { name: "Accept invitation" }).click();
    await expect(invitee.page).toHaveURL(new RegExp(`/${slug}\\?notice=joined$`));
    expect(await membership(slug, invitee.email)).toMatchObject({ role: "ADMIN", status: "ACTIVE" });
    await scanner.close();
    await invitee.context.close();
  });
});

test.describe("who may invite", () => {
  test("an admin is offered manager and employee only, and forged roles are refused", async ({ page, browser }) => {
    test.slow();
    await registerAndVerify(page);
    const slug = await createOrganization(page, "Role Limits LLC");
    const admin = await newUser(browser, "Ada Admin");
    await addMember(slug, admin.email, "ADMIN");

    await admin.page.goto(`/${slug}/members`);
    const options = admin.page.getByTestId("invite-form").getByLabel("Role").locator("option:not([disabled])");
    await expect(options).toHaveText(["Manager", "Employee"]);

    // Rewrites the outgoing request, as an attacker with a proxy would.
    const forge = async (actor: Page, role: string) => {
      const email = uniqueEmail(`forged-${role.toLowerCase()}`);
      let rewritten = 0;
      const matcher = (url: URL) => url.pathname === `/${slug}/members`;
      await actor.route(matcher, async (route) => {
        const body = route.request().postData();
        if (route.request().method() !== "POST" || !body) return route.continue();
        const field = /(name="(?:_?\d+_)?role"\r\n\r\n)[^\r]*/;
        if (field.test(body)) rewritten++;
        await route.continue({ postData: body.replace(field, `$1${role}`) });
      });
      await sendInvitation(actor, slug, email, "EMPLOYEE");
      await expect.poll(() => rewritten).toBe(1);
      await actor.unroute(matcher);
      return email;
    };

    for (const role of ["OWNER", "ADMIN"]) {
      const email = await forge(admin.page, role);
      await expect(admin.page.getByTestId("form-message")).toHaveText(NOT_ALLOWED);
      expect(await invitations(slug, email)).toEqual([]);
      expect(await emailCount(email)).toBe(0);
    }
    // Nobody may invite an owner, the owner included.
    const ownerForged = await forge(page, "OWNER");
    await expect(page.getByTestId("form-message")).toHaveText(NOT_ALLOWED);
    expect(await invitations(slug, ownerForged)).toEqual([]);
    // A role that does not exist is a validation error, not a crash.
    const nonsense = await forge(admin.page, "SUPERADMIN");
    await expect(admin.page.getByText("Choose a role.")).toBeVisible();
    expect(await invitations(slug, nonsense)).toEqual([]);

    // What the admin is allowed to do still works.
    const legitimate = uniqueEmail("legit");
    await inviteAndGetLink(admin.page, slug, legitimate, "MANAGER");
    expect(await invitations(slug, legitimate)).toMatchObject([{ role: "MANAGER", status: "PENDING" }]);
    // Visible text only: the markup carries hashed asset names that can match by chance.
    expect((await admin.page.locator("body").innerText()).match(/prisma|P20\d\d|invitations_|SELECT |token_hash/)?.[0]).toBeUndefined();
    await admin.context.close();
  });

  test("managers and employees get no invitation controls, and replaying an admin's requests gets them nowhere", async ({
    page,
    browser,
  }) => {
    test.slow();
    await registerAndVerify(page);
    const slug = await createOrganization(page, "Closed Doors Co");
    const [admin, manager, employee] = await Promise.all([
      newUser(browser, "Ann Admin"),
      newUser(browser, "Max Manager"),
      newUser(browser, "Eve Employee"),
    ]);
    await addMember(slug, admin.email, "ADMIN");
    await addMember(slug, manager.email, "MANAGER");
    await addMember(slug, employee.email, "EMPLOYEE");
    const pending = uniqueEmail("pending");
    await inviteAndGetLink(page, slug, pending, "EMPLOYEE");
    const [target] = await invitations(slug, pending);

    for (const viewer of [manager, employee]) {
      await viewer.page.goto(`/${slug}/members`);
      await expect(viewer.page.getByTestId("member-list")).toBeVisible();
      await expect(viewer.page.getByTestId("invite-form")).toHaveCount(0);
      await expect(viewer.page.getByTestId("invitation-row")).toHaveCount(0);
      // Pending addresses are not disclosed to them at all.
      expect(await viewer.page.content()).not.toContain(pending);
    }

    // Capture the admin's genuine requests: invite, resend and revoke.
    const path = `/${slug}/members`;
    const captured = uniqueEmail("captured");
    const inviteRequest = await captureAction(admin.page, path, () =>
      sendInvitation(admin.page, slug, captured, "EMPLOYEE"),
    );
    await expect(admin.page).toHaveURL(/notice=invitation-sent$/);
    await backdateLastSend(slug, pending);
    await admin.page.goto(path);
    const resendRequest = await captureAction(admin.page, path, () =>
      invitationRow(admin.page, pending).getByRole("button", { name: /Resend/ }).click(),
    );
    await expect(admin.page).toHaveURL(/notice=invitation-resent$/);
    const revokeRequest = await captureAction(admin.page, path, async () => {
      await invitationRow(admin.page, captured).getByRole("button", { name: /^Revoke/ }).click();
      await invitationRow(admin.page, captured).getByRole("button", { name: /Confirm/ }).click();
    });
    await expect(admin.page).toHaveURL(/notice=invitation-revoked$/);
    await backdateLastSend(slug, pending);
    const stateBefore = await invitations(slug, pending);

    // Replayed with a manager's and an employee's session.
    for (const viewer of [manager, employee]) {
      const forged = uniqueEmail("replayed");
      const responses = [
        await replayAction(viewer.context, inviteRequest, { email: forged }),
        await replayAction(viewer.context, resendRequest),
        await replayAction(viewer.context, revokeRequest, { invitationId: target!.id }),
      ];
      for (const response of responses) {
        const body = await response.text();
        expect(body).not.toMatch(/prisma|P20\d\d|token_hash|SELECT /i);
        expect(body).not.toContain(target!.token_hash);
      }
      expect(await invitations(slug, forged)).toEqual([]);
      expect(await emailCount(forged)).toBe(0);
    }
    expect(await invitations(slug, pending)).toEqual(stateBefore);
    expect(await emailCount(pending)).toBe(2);

    // Control: the very same replay with the admin's own session does work,
    // so the refusals above are the server's decision, not a broken replay.
    const control = uniqueEmail("control");
    await replayAction(admin.context, inviteRequest, { email: control });
    expect(await invitations(slug, control)).toMatchObject([{ role: "EMPLOYEE", status: "PENDING" }]);

    for (const visitor of [admin, manager, employee]) await visitor.context.close();
  });

  test("an invitation of another organization cannot be resent, revoked or reached by changing the form", async ({
    page,
    browser,
  }) => {
    test.slow();
    await registerAndVerify(page);
    const victim = await createOrganization(page, "Victim Works");
    const victimInvitee = uniqueEmail("victim-invitee");
    const victimLink = await inviteAndGetLink(page, victim, victimInvitee, "EMPLOYEE");
    const [victimInvitation] = await invitations(victim, victimInvitee);

    const attacker = await newUser(browser, "Otto Outsider");
    const own = await createOrganization(attacker.page, "Attacker Org");
    const ownInvitee = uniqueEmail("own-invitee");
    await inviteAndGetLink(attacker.page, own, ownInvitee, "EMPLOYEE");
    const path = `/${own}/members`;

    // The attacker owns their organization, so every control is available.
    const revokeRequest = await captureAction(attacker.page, path, async () => {
      await invitationRow(attacker.page, ownInvitee).getByRole("button", { name: /^Revoke/ }).click();
      await invitationRow(attacker.page, ownInvitee).getByRole("button", { name: /Confirm/ }).click();
    });
    await expect(attacker.page).toHaveURL(/notice=invitation-revoked$/);
    const inviteRequest = await captureAction(attacker.page, path, () =>
      sendInvitation(attacker.page, own, uniqueEmail("another"), "EMPLOYEE"),
    );
    await expect(attacker.page).toHaveURL(/notice=invitation-sent$/);

    // 1. Their own slug, the victim's invitation id.
    await replayAction(attacker.context, revokeRequest, { invitationId: victimInvitation!.id });
    // 2. The victim's slug in the form, and in the URL as well.
    const viaSlug = await replayAction(attacker.context, revokeRequest, {
      invitationId: victimInvitation!.id,
      orgSlug: victim,
    });
    const smuggled = uniqueEmail("smuggled");
    const inviteViaSlug = await replayAction(
      attacker.context,
      inviteRequest,
      { email: smuggled, orgSlug: victim },
      `/${victim}/members`,
    );
    for (const response of [viaSlug, inviteViaSlug]) {
      expect(await response.text()).not.toContain("Victim Works");
    }

    expect(await invitations(victim, victimInvitee)).toEqual([victimInvitation]);
    expect(await invitations(victim, smuggled)).toEqual([]);
    expect(await emailCount(smuggled)).toBe(0);

    // Through the UI the same attempt reads "not found".
    await attacker.page.goto(path);
    const matcher = (url: URL) => url.pathname === path;
    await attacker.page.route(matcher, async (route) => {
      const body = route.request().postData();
      if (route.request().method() !== "POST" || !body) return route.continue();
      await route.continue({
        postData: body.replace(/(name="(?:_?\d+_)?invitationId"\r\n\r\n)[^\r]*/, `$1${victimInvitation!.id}`),
      });
    });
    const row = attacker.page.getByTestId("invitation-row").first();
    await row.getByRole("button", { name: /^Revoke/ }).click();
    await row.getByRole("button", { name: /Confirm/ }).click();
    await expect(attacker.page.getByTestId("invitation-action-error")).toHaveText("That invitation could not be found.");
    await attacker.page.unroute(matcher);

    // The victim's invitation still works for its recipient.
    const visitor = await newVisitor(browser);
    await visitor.page.goto(victimLink);
    await expect(visitor.page.getByRole("heading", { name: "Join Victim Works" })).toBeVisible();
    // And the attacker cannot see the victim's members page at all.
    expect((await attacker.page.request.get(`/${victim}/members`, { maxRedirects: 0 })).status()).toBe(404);
    await visitor.context.close();
    await attacker.context.close();
  });
});

test.describe("accepting as the wrong person, or twice", () => {
  test("a different account cannot accept, even with the recipient's page open in front of it", async ({
    page,
    browser,
  }) => {
    test.slow();
    await registerAndVerify(page);
    const slug = await createOrganization(page, "Right Person Only");
    const recipient = await newUser(browser, "Rae Recipient");
    const stranger = await newUser(browser, "Stan Stranger");
    const link = await inviteAndGetLink(page, slug, recipient.email, "ADMIN");

    // The stranger opens the link: told it is for someone else, no Accept button.
    await stranger.page.goto(link);
    await expect(stranger.page.getByTestId("invitation-mismatch")).toContainText(stranger.email);
    await expect(stranger.page.getByRole("button", { name: "Accept invitation" })).toHaveCount(0);
    expect(await stranger.page.content()).not.toContain(recipient.email);

    // The recipient's page, with the Accept button, but the session behind
    // it swapped for the stranger's: the request is genuine in every respect
    // except who is making it.
    await recipient.page.goto(link);
    await expect(recipient.page.getByRole("button", { name: "Accept invitation" })).toBeVisible();
    const recipientCookies = await recipient.context.cookies();
    await becomeUser(recipient.context, stranger.context);
    await recipient.page.getByRole("button", { name: "Accept invitation" }).click();
    await expect(recipient.page.getByTestId("form-message")).toHaveText(
      "This invitation was sent to a different email address. Sign in with that address to accept it.",
    );
    expect(await membership(slug, stranger.email)).toBeUndefined();
    expect((await invitations(slug, recipient.email))[0]!.status).toBe("PENDING");

    // With no session at all the same click leads to sign-in, and joins nobody.
    await recipient.context.clearCookies();
    await recipient.page.getByRole("button", { name: "Accept invitation" }).click();
    await expect(recipient.page).toHaveURL(/\/sign-in\?next=%2Finvite%3Ftoken%3D/);
    expect(await membership(slug, recipient.email)).toBeUndefined();

    // An account whose address is no longer verified is refused too.
    await recipient.context.clearCookies();
    await recipient.context.addCookies(recipientCookies);
    await recipient.page.goto(link);
    await expect(recipient.page.getByRole("button", { name: "Accept invitation" })).toBeVisible();
    await sql(`UPDATE users SET email_verified = false WHERE email = $1`, [recipient.email]);
    await recipient.page.getByRole("button", { name: "Accept invitation" }).click();
    await expect(recipient.page.getByTestId("form-message")).toHaveText(
      "Confirm your email address before accepting an invitation.",
    );
    expect(await membership(slug, recipient.email)).toBeUndefined();

    // The invitation survived all of it, and the real recipient can still use it.
    await sql(`UPDATE users SET email_verified = true WHERE email = $1`, [recipient.email]);
    await recipient.page.goto(link);
    await recipient.page.getByRole("button", { name: "Accept invitation" }).click();
    await expect(recipient.page).toHaveURL(new RegExp(`/${slug}\\?notice=joined$`));
    expect(await membership(slug, recipient.email)).toMatchObject({ role: "ADMIN", status: "ACTIVE" });
    await recipient.context.close();
    await stranger.context.close();
  });

  test("two tabs accepting at the same moment produce one membership", async ({ page, browser }) => {
    await registerAndVerify(page);
    const slug = await createOrganization(page, "One Seat Only");
    const invitee = await newUser(browser, "Tia Twotabs");
    const link = await inviteAndGetLink(page, slug, invitee.email, "EMPLOYEE");
    const second = await invitee.context.newPage();
    const tabs = [invitee.page, second];
    for (const tab of tabs) {
      await tab.goto(link);
      await expect(tab.getByRole("button", { name: "Accept invitation" })).toBeVisible();
    }

    await Promise.all(tabs.map((tab) => tab.getByRole("button", { name: "Accept invitation" }).click()));

    // One tab joined; the other was told the invitation is spent.
    await expect
      .poll(async () => {
        const states = await Promise.all(
          tabs.map(async (tab) =>
            new URL(tab.url()).pathname === `/${slug}`
              ? "joined"
              : (await tab.getByTestId("form-message").count()) > 0
                ? await tab.getByTestId("form-message").innerText()
                : "waiting",
          ),
        );
        return states.sort();
      })
      .toEqual([NO_LONGER_VALID, "joined"].sort());
    const rows = await sql(
      `SELECT m.id FROM organization_members m
         JOIN organizations o ON o.id = m.organization_id JOIN users u ON u.id = m.user_id
        WHERE o.slug = $1 AND u.email = $2`,
      [slug, invitee.email],
    );
    expect(rows).toHaveLength(1);
    expect(await activity(slug, "invitation.accepted")).toHaveLength(1);
    await invitee.context.close();
  });

  test("a member who accepts a higher-role invitation keeps their role; a removed member returns with the invited one", async ({
    page,
    browser,
  }) => {
    test.slow();
    await registerAndVerify(page);
    const slug = await createOrganization(page, "No Shortcuts Org");
    const current = await newUser(browser, "Cy Current");
    const former = await newUser(browser, "Flo Former");
    // Invited as admin before either had any membership.
    const currentLink = await inviteAndGetLink(page, slug, current.email, "ADMIN");
    await addMember(slug, former.email, "ADMIN", "REMOVED");
    const formerLink = await inviteAndGetLink(page, slug, former.email, "EMPLOYEE");
    // Meanwhile the first person became an employee another way.
    await addMember(slug, current.email, "EMPLOYEE");

    await current.page.goto(currentLink);
    await current.page.getByRole("button", { name: "Accept invitation" }).click();
    await expect(current.page).toHaveURL(new RegExp(`/${slug}\\?notice=already-member$`));
    await expect(current.page.getByRole("status")).toContainText("Your role has not changed.");
    expect(await membership(slug, current.email)).toMatchObject({ role: "EMPLOYEE", status: "ACTIVE" });

    await former.page.goto(formerLink);
    await former.page.getByRole("button", { name: "Accept invitation" }).click();
    await expect(former.page).toHaveURL(new RegExp(`/${slug}\\?notice=joined$`));
    // Back in, as an employee: not as the admin they once were.
    expect(await membership(slug, former.email)).toMatchObject({ role: "EMPLOYEE", status: "ACTIVE" });
    await expect(former.page.getByText("Your role")).toContainText("Employee");
    await current.context.close();
    await former.context.close();
  });
});

test.describe("resending, revoking and expiry", () => {
  test("a resend replaces the link: the old one is dead, the new one works, and it is limited", async ({
    page,
    browser,
  }) => {
    test.slow();
    await registerAndVerify(page);
    const slug = await createOrganization(page, "Second Notice Ltd");
    const invitee = await newUser(browser, "Lee Latecomer");
    const first = await inviteAndGetLink(page, slug, invitee.email, "MANAGER");

    // Immediately: refused, and no second email is sent.
    await invitationRow(page, invitee.email).getByRole("button", { name: /Resend/ }).click();
    await expect(page.getByTestId("invitation-action-error")).toHaveText(
      "That invitation was sent a moment ago. Wait a minute before sending it again.",
    );
    // Inviting the same address again is the same thing, and is refused the same way.
    await sendInvitation(page, slug, invitee.email, "MANAGER");
    await expect(page.getByTestId("form-message")).toContainText("sent a moment ago");
    // A different role for the same address is a conflict, not an overwrite.
    await sendInvitation(page, slug, invitee.email, "ADMIN");
    await expect(page.getByTestId("form-message")).toContainText("already has a pending invitation");
    expect(await invitations(slug, invitee.email)).toMatchObject([{ role: "MANAGER", send_count: 1 }]);
    expect(await emailCount(invitee.email)).toBe(2); // verification + one invitation

    // A minute later (moved in the database rather than waited for).
    await backdateLastSend(slug, invitee.email);
    await page.goto(`/${slug}/members`);
    await invitationRow(page, invitee.email).getByRole("button", { name: /Resend/ }).click();
    await expect(page).toHaveURL(/notice=invitation-resent$/);
    await expect(page.getByRole("status")).toContainText("The earlier link no longer works.");
    await expect(invitationRow(page, invitee.email)).toContainText("Sent 2 of 5 times");

    const links = await invitationLinks(invitee.email, 2);
    const second = links.find((link) => link !== first)!;
    expect(links).toContain(first);
    expect(tokenOf(second)).not.toBe(tokenOf(first));
    expect(await invitations(slug, invitee.email)).toMatchObject([
      { status: "PENDING", send_count: 2, token_hash: hashOf(tokenOf(second)) },
    ]);

    await invitee.page.goto(first);
    await expect(invitee.page.getByRole("heading", { name: INVALID })).toBeVisible();
    await invitee.page.goto(second);
    await invitee.page.getByRole("button", { name: "Accept invitation" }).click();
    await expect(invitee.page).toHaveURL(new RegExp(`/${slug}\\?notice=joined$`));

    // After five sends there is nothing left to resend.
    const capped = uniqueEmail("capped");
    await inviteAndGetLink(page, slug, capped, "EMPLOYEE");
    await sql(
      `UPDATE invitations i SET send_count = 5, last_sent_at = now() - interval '1 hour'
         FROM organizations o WHERE o.id = i.organization_id AND o.slug = $1 AND i.email = $2`,
      [slug, capped],
    );
    await page.goto(`/${slug}/members`);
    await expect(invitationRow(page, capped)).toContainText("Sent 5 of 5 times");
    await expect(invitationRow(page, capped).getByRole("button", { name: /Resend/ })).toHaveCount(0);
    await sendInvitation(page, slug, capped, "EMPLOYEE");
    await expect(page.getByTestId("form-message")).toContainText("maximum number of times");
    expect(await emailCount(capped)).toBe(1);
    await invitee.context.close();
  });

  test("revoked and expired invitations show one page and admit nobody", async ({ page, browser }) => {
    test.slow();
    await registerAndVerify(page);
    const slug = await createOrganization(page, "Closed Offers Co");
    const revokedUser = await newUser(browser, "Rex Revoked");
    const expiredUser = await newUser(browser, "Exa Expired");
    const revokedLink = await inviteAndGetLink(page, slug, revokedUser.email, "EMPLOYEE");
    const expiredLink = await inviteAndGetLink(page, slug, expiredUser.email, "EMPLOYEE");

    // Both recipients have the page open, with a live Accept button.
    for (const [user, link] of [[revokedUser, revokedLink], [expiredUser, expiredLink]] as const) {
      await user.page.goto(link);
      await expect(user.page.getByRole("button", { name: "Accept invitation" })).toBeVisible();
    }

    await page.goto(`/${slug}/members`);
    await invitationRow(page, revokedUser.email).getByRole("button", { name: /^Revoke/ }).click();
    await invitationRow(page, revokedUser.email).getByRole("button", { name: /Confirm/ }).click();
    await expect(page).toHaveURL(/notice=invitation-revoked$/);
    await expect(invitationRow(page, revokedUser.email)).toHaveCount(0);
    await sql(
      `UPDATE invitations i SET expires_at = now() - interval '1 second'
         FROM organizations o WHERE o.id = i.organization_id AND o.slug = $1 AND i.email = $2`,
      [slug, expiredUser.email],
    );
    // The owner sees the timed-out one marked, with no way to resend it.
    await page.goto(`/${slug}/members`);
    await expect(invitationRow(page, expiredUser.email)).toContainText("Expired");
    await expect(invitationRow(page, expiredUser.email).getByRole("button", { name: /Resend/ })).toHaveCount(0);

    // Pressing the button that was already on screen: one answer for both.
    for (const user of [revokedUser, expiredUser]) {
      await user.page.getByRole("button", { name: "Accept invitation" }).click();
      await expect(user.page.getByTestId("form-message")).toHaveText(NO_LONGER_VALID);
      expect(await membership(slug, user.email)).toBeUndefined();
    }
    // Opening the links afresh: one page for both, identical to a made-up token.
    const visitor = await newVisitor(browser);
    const texts: string[] = [];
    for (const link of [revokedLink, expiredLink, `/invite?token=${"A".repeat(43)}`, "/invite?token=short", "/invite"]) {
      const response = await visitor.page.goto(link);
      expect(response?.status()).toBe(200);
      await expect(visitor.page.getByTestId("invitation-invalid")).toBeVisible();
      texts.push((await visitor.page.locator("main").innerText()).trim());
    }
    expect(new Set(texts).size).toBe(1);

    // The attempt closed the timed-out invitation, so it has left the pending list.
    await page.goto(`/${slug}/members`);
    await expect(invitationRow(page, expiredUser.email)).toHaveCount(0);
    expect((await invitations(slug, revokedUser.email))[0]!.status).toBe("REVOKED");
    expect((await invitations(slug, expiredUser.email))[0]!.status).toBe("EXPIRED");

    // Inviting the expired address again issues a fresh invitation.
    await sendInvitation(page, slug, expiredUser.email, "MANAGER");
    await expect(page).toHaveURL(/notice=invitation-sent$/);
    expect((await invitations(slug, expiredUser.email)).map((row) => row.status)).toEqual(["EXPIRED", "PENDING"]);
    for (const visitorContext of [visitor.context, revokedUser.context, expiredUser.context]) await visitorContext.close();
  });

  test("an invitation from someone who has since lost the right to invite grants nothing", async ({ page, browser }) => {
    test.slow();
    await registerAndVerify(page);
    const slug = await createOrganization(page, "Standing Matters");
    const admin = await newUser(browser, "Dee Demoted");
    await addMember(slug, admin.email, "ADMIN");
    const invitee = await newUser(browser, "Ian Invited");
    const link = await inviteAndGetLink(admin.page, slug, invitee.email, "MANAGER");

    // The owner demotes the admin through the UI.
    await page.goto(`/${slug}/members`);
    const row = page.getByTestId("member-row").filter({ hasText: admin.email });
    await row.getByLabel("New role for Dee Demoted").selectOption("EMPLOYEE");
    await row.getByRole("button", { name: /Change role/ }).click();
    await expect(page).toHaveURL(/notice=role-changed$/);

    await invitee.page.goto(link);
    await invitee.page.getByRole("button", { name: "Accept invitation" }).click();
    await expect(invitee.page.getByTestId("form-message")).toHaveText(NO_LONGER_VALID);
    expect(await membership(slug, invitee.email)).toBeUndefined();
    expect((await invitations(slug, invitee.email))[0]!.status).toBe("REVOKED");
    expect(await activity(slug, "invitation.revoked")).toMatchObject([{ metadata: { reason: "inviter_not_authorized" } }]);
    await admin.context.close();
    await invitee.context.close();
  });

  test("deleting the organization kills its pending invitations", async ({ page, browser }) => {
    await registerAndVerify(page);
    const slug = await createOrganization(page, "Soon Gone GmbH");
    const invitee = await newUser(browser, "Gil Ghosted");
    const link = await inviteAndGetLink(page, slug, invitee.email, "ADMIN");
    await invitee.page.goto(link);
    await expect(invitee.page.getByRole("button", { name: "Accept invitation" })).toBeVisible();

    await page.goto(`/${slug}/settings`);
    await page.getByLabel(/to confirm/).fill(slug);
    await page.getByRole("button", { name: "Delete organization" }).click();
    await expect(page).toHaveURL(/\/organizations\?notice=organization-deleted$/);

    // The button already on the recipient's screen, then the link afresh.
    await invitee.page.getByRole("button", { name: "Accept invitation" }).click();
    await expect(invitee.page.getByTestId("form-message")).toHaveText(NO_LONGER_VALID);
    await invitee.page.goto(link);
    await expect(invitee.page.getByRole("heading", { name: INVALID })).toBeVisible();
    expect(await invitee.page.content()).not.toContain("Soon Gone GmbH");

    expect(await organization(slug)).toMatchObject({ deleted: true });
    expect((await invitations(slug, invitee.email))[0]!.status).toBe("REVOKED");
    expect(await membership(slug, invitee.email)).toBeUndefined();
    expect((await invitee.page.request.get(`/${slug}`, { maxRedirects: 0 })).status()).toBe(404);
    await invitee.context.close();
  });
});

test.describe("page health", () => {
  test("invitation pages render without client-side errors, in light and dark, on a phone", async ({
    page,
    browser,
  }) => {
    await registerAndVerify(page);
    const slug = await createOrganization(page, "Healthy Invites");
    const link = await inviteAndGetLink(page, slug, uniqueEmail("health"), "EMPLOYEE");

    const errors: string[] = [];
    const watch = (target: Page) => {
      target.on("pageerror", (error) => errors.push(error.message));
      target.on("console", (message) => {
        if (message.type() === "error") errors.push(message.text());
      });
    };
    watch(page);
    const phone = await browser.newContext({ viewport: { width: 375, height: 740 }, colorScheme: "dark" });
    const phonePage = await phone.newPage();
    watch(phonePage);

    await page.goto(`/${slug}/members`);
    await page.waitForLoadState("networkidle");
    await expect(page.getByTestId("invitation-row")).toHaveCount(1);
    for (const path of [link, "/invite", "/invite?declined=1"]) {
      await phonePage.goto(path);
      await phonePage.waitForLoadState("networkidle");
      await expect(phonePage.getByRole("heading", { level: 1 })).toBeVisible();
      // Nothing wider than the screen.
      expect(await phonePage.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
    }
    // The members page with its invitation controls, at phone width too.
    await page.setViewportSize({ width: 375, height: 740 });
    await page.reload();
    await expect(page.getByTestId("invite-form")).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);

    expect(errors).toEqual([]);
    await phone.close();
  });
});
