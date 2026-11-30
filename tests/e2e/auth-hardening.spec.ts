import {
  expect,
  PASSWORD,
  randomIp,
  registerAndVerify,
  SESSION_COOKIE,
  signIn,
  signUp,
  test,
  uniqueEmail,
  urlsIn,
  waitForEmailMessage,
} from "./support/fixtures";

/**
 * Follow-up hardening: automated link scanners, the disabled verification
 * endpoint, and what a browser keeps after navigation and sign-out.
 */

test.describe("email scanners cannot verify an address", () => {
  test("a scanner that fetches every link, runs the page's scripts and probes the API verifies nothing", async ({
    page,
    browser,
    playwright,
    baseURL,
  }) => {
    const email = uniqueEmail("scanned");
    await signUp(page, { email });
    await expect(page).toHaveURL(/\/verify-email\?sent=1$/);
    const message = await waitForEmailMessage(email, /Confirm your email/);

    // --- The scanner: no user interaction of any kind. ---
    const scannerIp = randomIp();
    const http = await playwright.request.newContext({
      baseURL,
      extraHTTPHeaders: { "x-forwarded-for": scannerIp },
    });

    // 1. Fetch every URL in the plain-text and HTML parts of the email.
    const emailUrls = [...new Set([...urlsIn(message.text), ...urlsIn(message.html)])];
    const verificationUrl = emailUrls.find((url) => url.includes("/verify-email?token="));
    expect(verificationUrl, "the email contains the confirmation link").toBeDefined();
    const fetched: { url: string; status: number }[] = [];
    let landingHtml = "";
    for (const url of emailUrls) {
      for (const method of ["get", "head"] as const) {
        const response = await http[method](url);
        fetched.push({ url, status: response.status() });
        if (method === "get" && url === verificationUrl) landingHtml = await response.text();
      }
    }
    // The link itself is a normal page, so a scanner sees nothing unusual.
    expect(fetched.find((entry) => entry.url === verificationUrl)?.status).toBe(200);

    // 2. Crawl one level: fetch every link found on the landing page.
    for (const url of urlsIn(landingHtml).filter((candidate) => candidate.startsWith(baseURL!))) {
      await http.get(url);
    }
    for (const [, path] of landingHtml.matchAll(/(?:href|action)="(\/[^"]*)"/g)) {
      await http.get(path!.replaceAll("&amp;", "&"));
    }

    // 3. Detonate it in a real browser with JavaScript, and wait.
    const sandbox = await browser.newContext({ extraHTTPHeaders: { "x-forwarded-for": scannerIp } });
    const sandboxPage = await sandbox.newPage();
    await sandboxPage.goto(verificationUrl!);
    await expect(sandboxPage.getByRole("button", { name: "Confirm my email" })).toBeVisible();
    await sandboxPage.waitForTimeout(3000);
    expect((await sandbox.cookies()).map((cookie) => cookie.name)).not.toContain(SESSION_COOKIE);

    // 4. A scanner that knows the auth library: take the token and call the
    //    library's own verification endpoint directly, every way it can.
    const token = new URL(verificationUrl!).searchParams.get("token")!;
    const encoded = encodeURIComponent(token);
    const probes = [
      await http.get(`/api/auth/verify-email?token=${encoded}`),
      await http.get(`/api/auth/verify-email?token=${encoded}&callbackURL=%2Faccount`),
      await http.get(`/api/auth/verify-email/?token=${encoded}`),
      await http.head(`/api/auth/verify-email?token=${encoded}`),
      await http.post(`/api/auth/verify-email?token=${encoded}`, { data: {} }),
      await http.post("/api/auth/verify-email", { data: { token } }),
    ];
    for (const [index, response] of probes.entries()) {
      expect(response.status(), `probe ${index}`).toBe(404);
      expect(response.headers()["set-cookie"], `probe ${index}`).toBeUndefined();
    }
    // A plain form post to the confirmation page, without the Server Action
    // protocol, just renders the page again: no cookie, nothing verified.
    const formPost = await http.post(`/verify-email?token=${encoded}`, { form: { token } });
    expect(formPost.headers()["set-cookie"]).toBeUndefined();
    expect((await http.storageState()).cookies).toEqual([]);
    await http.dispose();
    await sandbox.close();

    // --- Nothing happened: the account is still unverified. ---
    await signIn(page, email);
    await expect(page.getByTestId("form-message")).toHaveText(
      "Confirm your email address before signing in.",
    );

    // --- The real person can still confirm, with one click. ---
    await page.goto(new URL(verificationUrl!).pathname + new URL(verificationUrl!).search);
    await page.getByRole("button", { name: "Confirm my email" }).click();
    await expect(page).toHaveURL(/\/organizations\?notice=verified$/);
    await page.goto("/account");
    await expect(page.getByTestId("account-email")).toHaveText(email);
  });

  test("the library's verification endpoint does not exist over HTTP", async ({ request }) => {
    for (const path of [
      "/api/auth/verify-email",
      "/api/auth/verify-email?token=anything",
      "/api/auth/verify-email?token=a.b.c&callbackURL=%2F",
    ]) {
      const response = await request.get(path, { maxRedirects: 0 });
      expect(response.status(), path).toBe(404);
      expect(response.headers().location, path).toBeUndefined();
    }
    // Neighbouring endpoints still answer.
    expect((await request.get("/api/auth/get-session")).status()).toBe(200);
  });
});

test.describe("nothing sensitive is left behind in the browser", () => {
  /** Lengths of every password field in the document, visible or hidden. */
  const passwordLengths = () =>
    [...document.querySelectorAll<HTMLInputElement>('input[type="password"]')].map(
      (input) => input.value.length,
    );

  test("a password typed and abandoned is cleared, and Back does not bring it back", async ({ page }) => {
    await page.goto("/sign-in");
    await page.getByLabel("Email").fill("someone@example.test");
    await page.getByLabel("Password").fill("typed but never submitted");

    // Client-side navigation away, without submitting.
    await page.getByRole("link", { name: "Create an account" }).click();
    await expect(page).toHaveURL(/\/sign-up$/);
    await expect(page.getByRole("heading", { name: "Create your account" })).toBeVisible();

    // Including the copy of the sign-in page Next.js keeps hidden.
    expect((await page.evaluate(passwordLengths)).every((length) => length === 0)).toBe(true);

    await page.goBack();
    await expect(page).toHaveURL(/\/sign-in$/);
    await expect(page.getByLabel("Password")).toHaveValue("");
    expect((await page.evaluate(passwordLengths)).every((length) => length === 0)).toBe(true);
  });

  test("passwords are cleared after a successful and after a failed sign-in", async ({ page }) => {
    const { email } = await registerAndVerify(page);
    await page.getByRole("button", { name: "Sign out" }).click();
    await expect(page).toHaveURL(/\/sign-in$/);

    await signIn(page, email, "wrong password 12345");
    await expect(page.getByTestId("form-message")).toBeVisible();
    await expect(page.getByLabel("Password")).toHaveValue("");

    await signIn(page, email, PASSWORD);
    await expect(page).toHaveURL(/\/organizations$/);
    await page.goto("/account");
    await expect(page.getByTestId("device-list")).toBeVisible();
    expect((await page.evaluate(passwordLengths)).every((length) => length === 0)).toBe(true);
  });

  test("a password typed into the change-password form is cleared when leaving the page", async ({ page }) => {
    await registerAndVerify(page);
    await page.getByLabel("Current password").fill(PASSWORD);
    await page.getByLabel("New password", { exact: true }).fill("a new passphrase 123");

    await page.getByRole("link", { name: "NEXUS" }).click();
    await expect(page).toHaveURL(/localhost:\d+\/$/);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();

    expect((await page.evaluate(passwordLengths)).every((length) => length === 0)).toBe(true);
  });

  test("after sign-out the previous user's data is gone from the document, and Back does not show it", async ({ page }) => {
    const { email } = await registerAndVerify(page);
    await expect(page.getByTestId("account-email")).toHaveText(email);

    await page.getByRole("button", { name: "Sign out" }).click();
    await expect(page).toHaveURL(/\/sign-in$/);
    await expect(page.getByRole("button", { name: "Sign in" })).toBeVisible();

    // Not merely hidden: absent. `count` and `content` include hidden nodes.
    await expect(page.getByTestId("account-email")).toHaveCount(0);
    await expect(page.getByTestId("device-list")).toHaveCount(0);
    expect(await page.content()).not.toContain(email);

    await page.goBack();
    await expect(page).toHaveURL(/\/sign-in/);
    await expect(page.getByRole("button", { name: "Sign in" })).toBeVisible();
    await expect(page.getByTestId("account-email")).toHaveCount(0);
    expect(await page.content()).not.toContain(email);
  });

  test("a session revoked from another device loses access at its next request, and its data is cleared", async ({
    page,
    browser,
  }) => {
    const { email } = await registerAndVerify(page);
    const other = await browser.newContext({ extraHTTPHeaders: { "x-forwarded-for": randomIp() } });
    const otherPage = await other.newPage();
    await signIn(otherPage, email);
    await expect(otherPage).toHaveURL(/\/organizations$/);
    await otherPage.goto("/account");
    await expect(otherPage.getByTestId("account-email")).toHaveText(email);

    // The first device signs the second one out.
    await page.goto("/account");
    await page.getByRole("button", { name: "Sign out all other devices" }).click();
    await expect(page).toHaveURL(/\/account\?notice=devices-signed-out$/);

    // The second device cannot do anything further: its next action is
    // refused and it is sent to sign-in. (A page it had already rendered
    // stays on its own screen until then; nothing can retract that.)
    await otherPage.getByLabel("Current password").fill(PASSWORD);
    await otherPage.getByLabel("New password", { exact: true }).fill("a new passphrase 123");
    await otherPage.getByLabel("Confirm new password").fill("a new passphrase 123");
    await otherPage.getByRole("button", { name: "Change password" }).click();

    await expect(otherPage).toHaveURL(/\/sign-in\?next=%2Faccount$/);
    await expect(otherPage.getByRole("button", { name: "Sign in" })).toBeVisible();
    await expect(otherPage.getByTestId("account-email")).toHaveCount(0);
    expect(await otherPage.content()).not.toContain(email);
    await other.close();
  });
});
