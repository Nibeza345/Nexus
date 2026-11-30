import type { Page } from "@playwright/test";

import { addMember, organizationsOwnedBy, sql } from "./support/database";
import { expect, randomIp, registerAndVerify, signIn, test } from "./support/fixtures";
import {
  becomeUser,
  createOrganization,
  freshSlug,
  newUser,
  newVisitor,
  NOT_FOUND,
  RATE_LIMITED,
  registerIn,
} from "./support/organizations";

/**
 * Milestone 4, Part B, against the production build: the real HTTP status of
 * a page the visitor may not see, and the limits on creating organizations.
 */

test.describe("HTTP status of organization pages", () => {
  test("a signed-in non-member receives a genuine 404, identical to an address that does not exist", async ({
    page,
    browser,
  }) => {
    await registerAndVerify(page);
    const owner = await newUser(browser, "Status Owner");
    const secret = await createOrganization(owner.page, "Status Secret Holdings");
    const missing = freshSlug("nonexistent");

    // `page.request` shares the signed-in browser's cookies. No redirects are
    // followed: the status asserted is the one the server sent for this URL.
    const fetchStatus = async (path: string) => {
      const response = await page.request.get(path, { maxRedirects: 0 });
      return { status: response.status(), body: await response.text(), headers: response.headers() };
    };

    for (const suffix of ["", "/members", "/settings"]) {
      const real = await fetchStatus(`/${secret}${suffix}`);
      const fake = await fetchStatus(`/${missing}${suffix}`);

      expect(real.status, `GET /${secret}${suffix}`).toBe(404);
      expect(fake.status).toBe(404);
      // Nothing in the response tells the two apart.
      expect(real.body).not.toContain("Status Secret Holdings");
      expect(real.body).toContain(NOT_FOUND);
      expect(real.headers["content-type"]).toBe(fake.headers["content-type"]);
      expect(real.headers["cache-control"]).toBe(fake.headers["cache-control"]);
      expect(real.headers.location).toBeUndefined();
    }

    // HEAD, as a link checker would send.
    expect((await page.request.head(`/${secret}`, { maxRedirects: 0 })).status()).toBe(404);

    // The browser's own navigation reports the same status.
    const navigation = await page.goto(`/${secret}`);
    expect(navigation?.status()).toBe(404);
    await expect(page.getByRole("heading", { name: NOT_FOUND })).toBeVisible();

    // The same URLs are 200 for someone who belongs there.
    for (const suffix of ["", "/members", "/settings"]) {
      expect((await owner.page.request.get(`/${secret}${suffix}`, { maxRedirects: 0 })).status()).toBe(200);
    }
    await owner.context.close();
  });

  test("a suspended, removed or former member receives 404; access returns as 200 when restored", async ({
    page,
    browser,
  }) => {
    const { email } = await registerAndVerify(page);
    const owner = await newUser(browser, "Gate Owner");
    const slug = await createOrganization(owner.page, "Gated Org");
    const statusFor = async () => (await page.request.get(`/${slug}`, { maxRedirects: 0 })).status();
    const setStatus = (status: string) =>
      sql(
        `UPDATE organization_members m SET status = $3::member_status
           FROM organizations o, users u
          WHERE o.id = m.organization_id AND u.id = m.user_id AND o.slug = $1 AND u.email = $2`,
        [slug, email, status],
      );

    expect(await statusFor()).toBe(404);
    await addMember(slug, email, "EMPLOYEE");
    expect(await statusFor()).toBe(200);
    for (const status of ["SUSPENDED", "REMOVED"]) {
      await setStatus(status);
      expect(await statusFor(), status).toBe(404);
    }
    await setStatus("ACTIVE");
    expect(await statusFor()).toBe(200);
    await owner.context.close();
  });

  test("a signed-out visitor is still redirected, never told whether the address exists", async ({ page, browser }) => {
    await registerAndVerify(page);
    const slug = await createOrganization(page, "Members Only Org");
    const anonymous = await browser.newContext();

    const existing = await anonymous.request.get(`/${slug}`, { maxRedirects: 0 });
    const missing = await anonymous.request.get(`/${freshSlug("nope")}`, { maxRedirects: 0 });

    expect([existing.status(), missing.status()]).toEqual([307, 307]);
    expect(await existing.text()).not.toContain("Members Only Org");
    await anonymous.close();
  });
});

test.describe("route classes, as served", () => {
  const PUBLIC = ["/", "/sign-in", "/sign-up", "/verify-email", "/forgot-password", "/reset-password", "/invite", "/design-system"];
  const AUTHENTICATED = ["/organizations", "/organizations/new", "/account"];
  const UNKNOWN = ["/dashboard", "/admin", "/Organizations", "/no-such-page/at/all"];

  test("public routes are served to a signed-out visitor", async ({ browser }) => {
    const anonymous = await browser.newContext();
    for (const path of PUBLIC) {
      const response = await anonymous.request.get(path, { maxRedirects: 0 });
      expect(response.status(), path).toBe(200);
    }
    await anonymous.close();
  });

  test("signed-in pages need a session and nothing else: a user in no organization reaches them", async ({
    page,
    browser,
  }) => {
    // Freshly registered: belongs to no organization at all.
    await registerAndVerify(page);
    for (const path of AUTHENTICATED) {
      expect((await page.request.get(path, { maxRedirects: 0 })).status(), path).toBe(200);
    }

    const anonymous = await browser.newContext();
    for (const path of AUTHENTICATED) {
      const response = await anonymous.request.get(path, { maxRedirects: 0 });
      expect(response.status(), path).toBe(307);
      expect(response.headers().location).toContain(`/sign-in?next=${encodeURIComponent(path)}`);
    }
    await anonymous.close();
  });

  test("unknown paths fail closed: sign-in when signed out, 404 when signed in", async ({ page, browser }) => {
    await registerAndVerify(page);
    const anonymous = await browser.newContext();
    for (const path of UNKNOWN) {
      expect((await anonymous.request.get(path, { maxRedirects: 0 })).status(), `${path} signed out`).toBe(307);
      const signedIn = await page.request.get(path, { maxRedirects: 0 });
      expect(signedIn.status(), `${path} signed in`).toBe(404);
      expect(await signedIn.text()).toContain(NOT_FOUND);
    }
    await anonymous.close();
  });
});

test.describe("limits on creating organizations", () => {
  const attempt = async (page: Page, slug: string) => {
    await page.goto("/organizations/new");
    await page.getByLabel("Organization name").fill("Limit Probe");
    await page.getByLabel("Address").fill(slug);
    await page.getByRole("button", { name: "Create organization" }).click();
  };

  test("a user may create five organizations a day, and no other session or address gets around it", async ({
    page,
    browser,
  }) => {
    test.slow();
    const { email } = await registerAndVerify(page);
    for (let created = 1; created <= 5; created++) await createOrganization(page, `Daily ${created}`);

    // The sixth is refused, in words that reveal nothing.
    const sixth = freshSlug("sixth");
    await attempt(page, sixth);
    await expect(page.getByTestId("form-message")).toHaveText(RATE_LIMITED);
    await expect(page).toHaveURL(/\/organizations\/new$/);

    // A different device: new session, new client address, same account.
    const elsewhere = await newVisitor(browser, randomIp());
    await signIn(elsewhere.page, email);
    await expect(elsewhere.page).toHaveURL(/\/organizations$/);
    await attempt(elsewhere.page, freshSlug("elsewhere"));
    await expect(elsewhere.page.getByTestId("form-message")).toHaveText(RATE_LIMITED);

    expect(await organizationsOwnedBy(email)).toBe(5);
    // Not a lockout: everything else still works for this account.
    await page.goto("/organizations");
    await expect(page.getByTestId("organization-list").getByRole("listitem")).toHaveCount(5);
    await page.goto("/account");
    await expect(page.getByTestId("account-email")).toHaveText(email);
    await elsewhere.context.close();
  });

  test("one client address is limited across attempts, whichever account makes them", async ({ page, browser }) => {
    test.slow();
    // This test's own address, shared by both accounts below.
    const sharedIp = randomIp();
    const first = await newVisitor(browser, sharedIp);
    const firstEmail = `ip-first-${Date.now()}@example.test`;
    await registerIn(first.page, "First On Address", firstEmail);

    // Ten attempts from this address: one success, then nine refused for a
    // taken address. Refused attempts count; they use no per-user allowance.
    const taken = await createOrganization(first.page, "Address Limit Org");
    for (let refused = 0; refused < 9; refused++) {
      await attempt(first.page, taken);
      await expect(first.page.getByText("That address is already in use. Choose another.")).toBeVisible();
    }
    // The eleventh is stopped before it reaches the database, valid or not.
    await attempt(first.page, freshSlug("eleventh"));
    await expect(first.page.getByTestId("form-message")).toHaveText(RATE_LIMITED);

    // Switching account does not help: the limit belongs to the address.
    const second = await newVisitor(browser, sharedIp);
    const secondEmail = `ip-second-${Date.now()}@example.test`;
    await registerIn(second.page, "Second On Address", secondEmail);
    await attempt(second.page, freshSlug("second"));
    await expect(second.page.getByTestId("form-message")).toHaveText(RATE_LIMITED);
    expect(await organizationsOwnedBy(secondEmail)).toBe(0);

    // The accounts themselves are not blocked: from another address the
    // first user, who has created one organization today, creates another.
    await becomeUser(page.context(), first.context);
    await createOrganization(page, "From Another Address");
    expect(await organizationsOwnedBy(firstEmail)).toBe(2);

    await first.context.close();
    await second.context.close();
  });
});
