import {
  emailCount,
  expect,
  linkFrom,
  PASSWORD,
  randomIp,
  registerAndVerify,
  SESSION_COOKIE,
  signIn,
  signUp,
  test,
  uniqueEmail,
  waitForEmail,
} from "./support/fixtures";
import { contentSecurityPolicy, permissionsPolicy } from "../../src/lib/security-headers";

const INVALID_CREDENTIALS = "The email or password is incorrect.";

test.describe("registration and email verification", () => {
  test("a new user registers, confirms by email and lands signed in", async ({ page }) => {
    const email = uniqueEmail();
    await signUp(page, { email, name: "Amina Keza" });

    await expect(page).toHaveURL(/\/verify-email\?sent=1$/);
    await expect(page.getByRole("heading", { name: "Check your email" })).toBeVisible();
    // No session yet.
    expect((await page.context().cookies()).map((cookie) => cookie.name)).not.toContain(SESSION_COOKIE);

    const link = linkFrom(await waitForEmail(email, /Confirm your email/));
    expect(link).toMatch(/^\/verify-email\?token=/);
    await page.goto(link);
    await page.getByRole("button", { name: "Confirm my email" }).click();

    await expect(page).toHaveURL(/\/organizations\?notice=verified$/);
    await expect(page.getByText("Signed in as Amina Keza")).toBeVisible();
    await expect(page.getByRole("heading", { name: "You are not in an organization yet" })).toBeVisible();

    await page.goto("/account");
    await expect(page.getByTestId("account-email")).toHaveText(email);
    await expect(page.getByText("Verified", { exact: true })).toBeVisible();
    await expect(page.getByText("Signed in as Amina Keza")).toBeVisible();
  });

  test("opening the emailed link does not verify the address; only pressing the button does", async ({
    page,
    browser,
  }) => {
    const email = uniqueEmail();
    await signUp(page, { email });
    const link = linkFrom(await waitForEmail(email, /Confirm your email/));

    // A mail scanner (or link preview) fetches the URL.
    const scanner = await browser.newContext({ extraHTTPHeaders: { "x-forwarded-for": randomIp() } });
    const scannerPage = await scanner.newPage();
    const response = await scannerPage.goto(link);
    expect(response?.status()).toBe(200);
    await expect(scannerPage.getByRole("button", { name: "Confirm my email" })).toBeVisible();
    expect(await scanner.cookies()).toEqual([]);
    await scanner.close();

    // The account is still unverified...
    await signIn(page, email);
    await expect(page.getByTestId("form-message")).toHaveText("Confirm your email address before signing in.");

    // ...and the real user can still use the link.
    await page.goto(link);
    await page.getByRole("button", { name: "Confirm my email" }).click();
    await expect(page).toHaveURL(/\/organizations\?notice=verified$/);
  });

  test("a verification link used a second time signs nobody in", async ({ page, browser }) => {
    const { verificationLink } = await registerAndVerify(page);

    const other = await browser.newContext({ extraHTTPHeaders: { "x-forwarded-for": randomIp() } });
    const otherPage = await other.newPage();
    await otherPage.goto(verificationLink);
    await otherPage.getByRole("button", { name: "Confirm my email" }).click();

    await expect(otherPage).toHaveURL(/\/sign-in\?verified=1$/);
    expect((await other.cookies()).map((cookie) => cookie.name)).not.toContain(SESSION_COOKIE);
    await other.close();
  });

  test("a tampered verification link is rejected and offers a new one", async ({ page }) => {
    await page.goto("/verify-email?token=eyJhbGciOiJIUzI1NiJ9.eyJlbWFpbCI6ImFAYi5jIn0.invalidsignature000000");
    await page.getByRole("button", { name: "Confirm my email" }).click();

    await expect(page.getByTestId("form-message")).toHaveText("This link is invalid or has expired. Request a new one.");
    await expect(page.getByRole("button", { name: "Send confirmation link" })).toBeVisible();
    await expect(page).toHaveURL(/\/verify-email/);
  });

  test("registering an existing email looks identical and emails the real owner instead", async ({ page, browser }) => {
    const { email } = await registerAndVerify(page);

    const attacker = await browser.newContext({ extraHTTPHeaders: { "x-forwarded-for": randomIp() } });
    const attackerPage = await attacker.newPage();
    await signUp(attackerPage, { email, name: "Attacker", password: "attacker password 1" });

    await expect(attackerPage).toHaveURL(/\/verify-email\?sent=1$/);
    await expect(attackerPage.getByRole("heading", { name: "Check your email" })).toBeVisible();
    expect(await attacker.cookies()).toEqual([]);
    await attacker.close();

    await waitForEmail(email, /already have a NEXUS account/);
    // The original password still works.
    await page.getByRole("button", { name: "Sign out" }).click();
    await signIn(page, email);
    await expect(page).toHaveURL(/\/organizations$/);
  });

  test("invalid input is reported per field and creates nothing", async ({ page }) => {
    const email = uniqueEmail();
    await page.goto("/sign-up");
    await page.getByLabel("Work email").fill("not-an-email");
    await page.getByLabel("Password").fill("short");
    await page.getByRole("button", { name: "Create account" }).click();

    await expect(page.getByText("Enter your name.")).toBeVisible();
    await expect(page.getByText("Enter a valid email address.")).toBeVisible();
    await expect(page.getByText("Use at least 12 characters.")).toBeVisible();
    await expect(page).toHaveURL(/\/sign-up$/);
    // The password field is never repopulated from the server.
    await expect(page.getByLabel("Password")).toHaveValue("");
    await expect(page.getByLabel("Work email")).toHaveValue("not-an-email");
    expect(await emailCount(email)).toBe(0);
  });
});

test.describe("sign-in and sign-out", () => {
  test("a wrong password and an unknown email produce the same message and no cookie", async ({ page }) => {
    const { email } = await registerAndVerify(page);
    await page.getByRole("button", { name: "Sign out" }).click();
    await expect(page).toHaveURL(/\/sign-in$/);

    await signIn(page, email, "definitely the wrong one");
    await expect(page.getByTestId("form-message")).toHaveText(INVALID_CREDENTIALS);

    await signIn(page, uniqueEmail("nobody"));
    await expect(page.getByTestId("form-message")).toHaveText(INVALID_CREDENTIALS);

    expect((await page.context().cookies()).map((cookie) => cookie.name)).not.toContain(SESSION_COOKIE);
    // The email is kept for correction; the password is not.
    await expect(page.getByLabel("Password")).toHaveValue("");
  });

  test("an unverified account cannot sign in and is offered a new confirmation link", async ({ page }) => {
    const email = uniqueEmail();
    await signUp(page, { email });
    await waitForEmail(email, /Confirm your email/);

    await signIn(page, email);

    await expect(page.getByTestId("form-message")).toHaveText("Confirm your email address before signing in.");
    await expect(page.getByRole("link", { name: "Send a new confirmation link" })).toBeVisible();
    expect((await page.context().cookies()).map((cookie) => cookie.name)).not.toContain(SESSION_COOKIE);
  });

  test("signing in sets an HttpOnly, SameSite=Lax session cookie; signing out removes it", async ({ page }) => {
    const { email } = await registerAndVerify(page);
    await page.getByRole("button", { name: "Sign out" }).click();
    await signIn(page, email);
    await expect(page).toHaveURL(/\/organizations$/);
    await page.goto("/account");

    const cookie = (await page.context().cookies()).find((entry) => entry.name === SESSION_COOKIE);
    expect(cookie).toMatchObject({ httpOnly: true, sameSite: "Lax", path: "/" });
    // The test server is plain http on localhost, so Secure is off here;
    // the https configuration is covered by the integration tests.
    expect(cookie?.secure).toBe(false);
    const sevenDays = 7 * 24 * 60 * 60;
    expect(cookie!.expires - Date.now() / 1000).toBeGreaterThan(sevenDays - 120);
    expect(cookie!.expires - Date.now() / 1000).toBeLessThanOrEqual(sevenDays + 5);
    // JavaScript on the page cannot read it.
    expect(await page.evaluate(() => document.cookie)).not.toContain("session_token");

    await page.getByRole("button", { name: "Sign out" }).click();
    await expect(page).toHaveURL(/\/sign-in$/);
    expect((await page.context().cookies()).map((entry) => entry.name)).not.toContain(SESSION_COOKIE);
  });

  test("a signed-in user is sent away from the sign-in and sign-up pages", async ({ page }) => {
    await registerAndVerify(page);

    await page.goto("/sign-in");
    await expect(page).toHaveURL(/\/organizations$/);
    await page.goto("/sign-up");
    await expect(page).toHaveURL(/\/organizations$/);
  });
});

test.describe("protected routes", () => {
  test("without a session cookie, /account redirects to sign-in before rendering", async ({ request }) => {
    const response = await request.get("/account", { maxRedirects: 0 });

    expect(response.status()).toBe(307);
    expect(response.headers().location).toMatch(/\/sign-in\?next=%2Faccount$/);
    expect(await response.text()).not.toContain("Signed in as");
  });

  test("a forged session cookie shows no account data and ends at sign-in", async ({ page, context, baseURL }) => {
    await context.addCookies([
      { name: SESSION_COOKIE, value: "forged-token.forged-signature", url: baseURL! },
    ]);

    await page.goto("/account");

    await expect(page).toHaveURL(/\/sign-in\?next=%2Faccount$/);
    await expect(page.getByTestId("account-email")).toHaveCount(0);
  });

  test("after signing in, the user returns to the page they asked for", async ({ page }) => {
    const { email } = await registerAndVerify(page);
    await page.getByRole("button", { name: "Sign out" }).click();
    // Wait for sign-out to finish before navigating away from it.
    await expect(page).toHaveURL(/\/sign-in$/);

    await page.goto("/account");
    await expect(page).toHaveURL(/\/sign-in\?next=%2Faccount$/);
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password").fill(PASSWORD);
    await page.getByRole("button", { name: "Sign in" }).click();

    await expect(page).toHaveURL(/\/account$/);
  });

  test("the next parameter cannot redirect to another site", async ({ page }) => {
    const { email } = await registerAndVerify(page);
    await page.getByRole("button", { name: "Sign out" }).click();
    // Wait for the sign-out to finish: navigating away first would abort it,
    // and a still-signed-in visitor is redirected away from the sign-in page.
    await expect(page).toHaveURL(/\/sign-in$/);

    for (const target of ["https://evil.example/phish", "//evil.example", "/\\evil.example"]) {
      await page.goto(`/sign-in?next=${encodeURIComponent(target)}`);
      await page.getByLabel("Email").fill(email);
      await page.getByLabel("Password").fill(PASSWORD);
      await page.getByRole("button", { name: "Sign in" }).click();

      await expect(page, target).toHaveURL(/localhost:\d+\/organizations$/);
      await page.goto("/account");
      await page.getByRole("button", { name: "Sign out" }).click();
      await expect(page).toHaveURL(/\/sign-in$/);
    }
  });

  test("a signed-out session cookie replayed later no longer works", async ({ page, context, baseURL }) => {
    await registerAndVerify(page);
    const stolen = (await context.cookies()).find((cookie) => cookie.name === SESSION_COOKIE)!;

    await page.getByRole("button", { name: "Sign out" }).click();
    await expect(page).toHaveURL(/\/sign-in$/);
    await context.addCookies([{ name: stolen.name, value: stolen.value, url: baseURL! }]);
    await page.goto("/account");

    await expect(page).toHaveURL(/\/sign-in\?next=%2Faccount$/);
  });
});

test.describe("password reset", () => {
  test("the request looks the same for an existing and a nonexistent email; only the former gets mail", async ({ page }) => {
    const { email } = await registerAndVerify(page);
    await page.getByRole("button", { name: "Sign out" }).click();
    const ghost = uniqueEmail("ghost");

    await page.goto("/forgot-password");
    await page.getByLabel("Email").fill(email);
    await page.getByRole("button", { name: "Send reset link" }).click();
    const messageForExisting = await page.getByRole("status").innerText();

    await page.goto("/forgot-password");
    await page.getByLabel("Email").fill(ghost);
    await page.getByRole("button", { name: "Send reset link" }).click();
    const messageForGhost = await page.getByRole("status").innerText();

    expect(messageForGhost).toBe(messageForExisting);
    await waitForEmail(email, /Reset your NEXUS password/);
    expect(await emailCount(ghost)).toBe(0);
  });

  test("a reset link sets a new password, signs out every device, and works only once", async ({ page, browser }) => {
    const { email } = await registerAndVerify(page);

    // A second device is signed in.
    const phone = await browser.newContext({ extraHTTPHeaders: { "x-forwarded-for": randomIp() } });
    const phonePage = await phone.newPage();
    await signIn(phonePage, email);
    await expect(phonePage).toHaveURL(/\/organizations$/);

    await page.getByRole("button", { name: "Sign out" }).click();
    await page.goto("/forgot-password");
    await page.getByLabel("Email").fill(email);
    await page.getByRole("button", { name: "Send reset link" }).click();
    const link = linkFrom(await waitForEmail(email, /Reset your NEXUS password/));
    expect(link).toMatch(/^\/reset-password\?token=/);

    const newPassword = "a brand new passphrase 9";
    await page.goto(link);
    await page.getByLabel("New password", { exact: true }).fill(newPassword);
    await page.getByLabel("Confirm new password").fill(newPassword);
    await page.getByRole("button", { name: "Set new password" }).click();

    await expect(page).toHaveURL(/\/sign-in\?reset=1$/);
    await expect(page.getByRole("status")).toContainText("Your password has been changed");
    await waitForEmail(email, /password was changed/);

    // The other device was signed out.
    await phonePage.goto("/account");
    await expect(phonePage).toHaveURL(/\/sign-in\?next=%2Faccount$/);
    await phone.close();

    // Old password fails, new one works.
    await signIn(page, email, PASSWORD);
    await expect(page.getByTestId("form-message")).toHaveText(INVALID_CREDENTIALS);
    await signIn(page, email, newPassword);
    await expect(page).toHaveURL(/\/organizations$/);
    await page.goto("/account");
    await page.getByRole("button", { name: "Sign out" }).click();

    // The link cannot be used again.
    await page.goto(link);
    await page.getByLabel("New password", { exact: true }).fill("yet another passphrase 3");
    await page.getByLabel("Confirm new password").fill("yet another passphrase 3");
    await page.getByRole("button", { name: "Set new password" }).click();
    await expect(page.getByTestId("form-message")).toHaveText("This link is invalid or has expired. Request a new one.");
    await signIn(page, email, "yet another passphrase 3");
    await expect(page.getByTestId("form-message")).toHaveText(INVALID_CREDENTIALS);
  });

  test("mismatched passwords are caught without spending the link", async ({ page }) => {
    const { email } = await registerAndVerify(page);
    await page.getByRole("button", { name: "Sign out" }).click();
    await page.goto("/forgot-password");
    await page.getByLabel("Email").fill(email);
    await page.getByRole("button", { name: "Send reset link" }).click();
    const link = linkFrom(await waitForEmail(email, /Reset your NEXUS password/));

    await page.goto(link);
    await page.getByLabel("New password", { exact: true }).fill("first passphrase 111");
    await page.getByLabel("Confirm new password").fill("second passphrase 222");
    await page.getByRole("button", { name: "Set new password" }).click();
    await expect(page.getByText("The passwords do not match.")).toBeVisible();

    await page.getByLabel("New password", { exact: true }).fill("first passphrase 111");
    await page.getByLabel("Confirm new password").fill("first passphrase 111");
    await page.getByRole("button", { name: "Set new password" }).click();
    await expect(page).toHaveURL(/\/sign-in\?reset=1$/);
  });

  test("the reset page without a token explains itself", async ({ page }) => {
    await page.goto("/reset-password");
    await expect(page.getByRole("heading", { name: "This link is not valid" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Request a new link" })).toBeVisible();
  });
});

test.describe("account: password change and devices", () => {
  test("changing the password needs the current one, and signs out other devices", async ({ page, browser }) => {
    const { email } = await registerAndVerify(page);
    const phone = await browser.newContext({ extraHTTPHeaders: { "x-forwarded-for": randomIp() } });
    const phonePage = await phone.newPage();
    await signIn(phonePage, email);
    await expect(phonePage).toHaveURL(/\/organizations$/);

    const newPassword = "changed passphrase 12345";
    await page.goto("/account");
    await page.getByLabel("Current password").fill("not my password");
    await page.getByLabel("New password", { exact: true }).fill(newPassword);
    await page.getByLabel("Confirm new password").fill(newPassword);
    await page.getByRole("button", { name: "Change password" }).click();
    await expect(page.getByText("The current password is incorrect.")).toBeVisible();

    await page.getByLabel("Current password").fill(PASSWORD);
    await page.getByLabel("New password", { exact: true }).fill(newPassword);
    await page.getByLabel("Confirm new password").fill(newPassword);
    await page.getByRole("button", { name: "Change password" }).click();
    await expect(page).toHaveURL(/\/account\?notice=password-changed$/);
    await expect(page.getByRole("status")).toHaveText(
      "Password changed. You have been signed out on your other devices.",
    );
    // The new password is in effect.
    await page.getByRole("button", { name: "Sign out" }).click();
    await signIn(page, email, PASSWORD);
    await expect(page.getByTestId("form-message")).toHaveText(INVALID_CREDENTIALS);
    await signIn(page, email, newPassword);
    await expect(page).toHaveURL(/\/organizations$/);

    // This device stays signed in; the other one does not.
    await page.goto("/account");
    await expect(page.getByTestId("account-email")).toHaveText(email);
    await phonePage.goto("/account");
    await expect(phonePage).toHaveURL(/\/sign-in\?next=%2Faccount$/);
    await phone.close();
  });

  test("the device list shows each session and can sign one out", async ({ page, browser }) => {
    const { email } = await registerAndVerify(page);
    const phone = await browser.newContext({
      extraHTTPHeaders: { "x-forwarded-for": "198.51.100.23" },
      userAgent:
        "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
    });
    const phonePage = await phone.newPage();
    await signIn(phonePage, email);
    await expect(phonePage).toHaveURL(/\/organizations$/);

    await page.goto("/account");
    const devices = page.getByTestId("device-list").getByRole("listitem");
    await expect(devices).toHaveCount(2);
    await expect(devices.filter({ hasText: "This device" })).toHaveCount(1);
    const phoneRow = devices.filter({ hasText: "Safari on iPhone" });
    await expect(phoneRow).toContainText("198.51.100.23");

    await phoneRow.getByRole("button", { name: /Sign out/ }).click();
    await expect(page).toHaveURL(/\/account\?notice=device-signed-out$/);
    await expect(page.getByRole("status")).toHaveText("That device has been signed out.");
    await expect(devices).toHaveCount(1);

    await phonePage.goto("/account");
    await expect(phonePage).toHaveURL(/\/sign-in\?next=%2Faccount$/);
    await phone.close();
  });

  test("the page never contains a session token", async ({ page, context }) => {
    await registerAndVerify(page);
    const cookie = (await context.cookies()).find((entry) => entry.name === SESSION_COOKIE)!;
    const token = decodeURIComponent(cookie.value).split(".")[0]!;

    await page.goto("/account");
    await expect(page.getByTestId("device-list")).toBeVisible();

    expect(await page.content()).not.toContain(token);
  });
});

test.describe("rate limiting", () => {
  test("repeated failed sign-ins from one address are blocked, including a correct password", async ({ page }) => {
    const { email } = await registerAndVerify(page);
    await page.getByRole("button", { name: "Sign out" }).click();
    await expect(page).toHaveURL(/\/sign-in$/);

    // The limit is 5 sign-in attempts per minute per address.
    for (let attempt = 1; attempt <= 5; attempt++) {
      await signIn(page, email, `wrong password ${attempt}`);
      await expect(page.getByTestId("form-message"), `attempt ${attempt}`).toHaveText(INVALID_CREDENTIALS);
    }

    await signIn(page, email, PASSWORD);
    await expect(page.getByTestId("form-message")).toHaveText("Too many attempts. Wait a moment and try again.");
    await expect(page).toHaveURL(/\/sign-in$/);
  });

  test("the HTTP API enforces the same limit", async ({ request }) => {
    const statuses: number[] = [];
    for (let attempt = 0; attempt < 6; attempt++) {
      const response = await request.post("/api/auth/sign-in/email", {
        data: { email: uniqueEmail(), password: PASSWORD },
      });
      statuses.push(response.status());
    }
    expect(statuses).toEqual([401, 401, 401, 401, 401, 429]);
  });
});

test.describe("HTTP API hygiene", () => {
  const INTERNALS = /prisma|postgres|argon2|node_modules|stack|\bat\s+\w+\s+\(|P20\d\d|sqlstate/i;

  test("error responses contain only a code and a message", async ({ request }) => {
    const cases = [
      { path: "/api/auth/sign-in/email", data: { email: uniqueEmail(), password: PASSWORD }, status: 401 },
      { path: "/api/auth/sign-in/email", data: { email: "bad", password: PASSWORD }, status: 400 },
      { path: "/api/auth/sign-up/email", data: { name: "U", email: uniqueEmail(), password: "short" }, status: 400 },
      { path: "/api/auth/reset-password", data: { token: "invalid-token-value", newPassword: PASSWORD }, status: 400 },
      { path: "/api/auth/change-password", data: { currentPassword: "a", newPassword: PASSWORD }, status: 401 },
    ];

    for (const { path, data, status } of cases) {
      const response = await request.post(path, { data });
      const text = await response.text();
      expect(response.status(), path).toBe(status);
      expect(text, path).not.toMatch(INTERNALS);
      for (const key of Object.keys(JSON.parse(text))) {
        expect(["code", "message"], `${path}: key ${key}`).toContain(key);
      }
      expect(response.headers()["set-cookie"], path).toBeUndefined();
    }
  });

  test("a cross-site POST is refused", async ({ request }) => {
    const response = await request.post("/api/auth/sign-in/email", {
      headers: { origin: "https://evil.example" },
      data: { email: uniqueEmail(), password: PASSWORD },
    });
    expect(response.status()).toBe(403);
  });

  test("the session endpoint returns null, not an error, when signed out", async ({ request }) => {
    const response = await request.get("/api/auth/get-session");
    expect(response.status()).toBe(200);
    expect(await response.json()).toBeNull();
  });

  test("security headers are set, and token pages send no referrer", async ({ request }) => {
    const home = await request.get("/");
    expect(home.headers()).toMatchObject({
      "x-content-type-options": "nosniff",
      "x-frame-options": "DENY",
      "referrer-policy": "strict-origin-when-cross-origin",
    });

    // The same policy on every kind of response: a prerendered page, a page behind sign-in (its redirect),
    // an API route, a missing page, and the health check.
    const expected = contentSecurityPolicy(true);
    for (const path of ["/", "/sign-in", "/sign-up", "/account", "/api/health", "/api/auth/get-session", "/no-such-page", "/no-such-org/projects"]) {
      const response = await request.get(path, { maxRedirects: 0 });
      const headers = response.headers();
      expect(headers["content-security-policy"], path).toBe(expected);
      expect(headers["permissions-policy"], path).toBe(permissionsPolicy());
      expect(headers["strict-transport-security"], path).toBe("max-age=63072000; includeSubDomains");
      expect(headers["x-content-type-options"], path).toBe("nosniff");
      expect(headers["cross-origin-opener-policy"], path).toBe("same-origin");
    }
    // What the policy that is actually served says, read from the response and not from our own function.
    const served = home.headers()["content-security-policy"]!;
    const directive = (name: string) => served.split("; ").find((part) => part.startsWith(`${name} `));
    expect(directive("default-src")).toBe("default-src 'self'");
    expect(directive("object-src")).toBe("object-src 'none'");
    expect(directive("base-uri")).toBe("base-uri 'self'");
    expect(directive("form-action")).toBe("form-action 'self'");
    expect(directive("frame-ancestors")).toBe("frame-ancestors 'none'");
    expect(directive("script-src")).toBe("script-src 'self' 'unsafe-inline'");
    expect(served).not.toContain("unsafe-eval");
    expect(served).not.toMatch(/https?:|\*/);

    for (const path of ["/reset-password?token=abc", "/verify-email?token=abc"]) {
      const response = await request.get(path);
      expect(response.headers()["referrer-policy"], path).toBe("no-referrer");
      expect(response.headers()["x-frame-options"], path).toBe("DENY");
    }
  });
});
