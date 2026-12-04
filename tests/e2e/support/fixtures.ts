import { randomInt, randomUUID } from "node:crypto";

import { expect, test as base, type BrowserContext, type Page } from "@playwright/test";

import { MAILPIT_URL } from "./environment.mjs";

export const PASSWORD = "correct horse battery staple";
export const SESSION_COOKIE = "nexus.session_token";

export const randomIp = () => `10.${randomInt(1, 255)}.${randomInt(0, 255)}.${randomInt(1, 255)}`;
export const uniqueEmail = (prefix = "user") =>
  `${prefix}-${randomUUID().replaceAll("-", "").slice(0, 12)}@example.test`;

/**
 * Every test presents its own client address, so rate-limit buckets are not
 * shared between tests running in parallel.
 */
export const test = base.extend<{ contentSecurityPolicyWatch: void }>({
  // (The callback is named `provide` because ESLint's React rules mistake
  // Playwright's conventional `use` for a React hook.)
  extraHTTPHeaders: async ({}, provide) => {
    await provide({ "x-forwarded-for": randomIp() });
  },

  /**
   * Every test, in every browser context it opens, also checks that the
   * browser reported no Content-Security-Policy violation: a blocked script,
   * style, image, connection or form. A policy that broke a page would
   * otherwise only show as a subtly wrong page.
   */
  contentSecurityPolicyWatch: [
    async ({ browser, context }, provide) => {
      const violations: string[] = [];
      const watch = (target: BrowserContext) => {
        target.on("console", (message) => {
          if (/content security policy/i.test(message.text())) violations.push(`${message.page()?.url() ?? "?"}: ${message.text()}`);
        });
      };
      watch(context);
      const newContext = browser.newContext.bind(browser);
      browser.newContext = async (options) => {
        const created = await newContext(options);
        watch(created);
        return created;
      };
      try {
        await provide();
      } finally {
        browser.newContext = newContext;
      }
      expect(violations, "Content-Security-Policy violations reported by the browser").toEqual([]);
    },
    { auto: true },
  ],
});

export { expect };

interface MailpitSummary {
  ID: string;
  Subject: string;
}

/** Waits for an email to an address whose subject matches, and returns its text. */
export async function waitForEmail(to: string, subject: RegExp, timeoutMs = 20_000): Promise<string> {
  return (await waitForEmailMessage(to, subject, timeoutMs)).text;
}

/** Every http(s) URL found in a block of text or HTML. */
export function urlsIn(content: string): string[] {
  const decoded = content.replaceAll("&amp;", "&");
  return [...new Set(decoded.match(/https?:\/\/[^\s"'<>]+/g) ?? [])];
}

/** Like waitForEmail, but returns both the text and the HTML part. */
export async function waitForEmailMessage(
  to: string,
  subject: RegExp,
  timeoutMs = 20_000,
): Promise<{ text: string; html: string }> {
  const deadline = Date.now() + timeoutMs;
  const query = encodeURIComponent(`to:"${to}"`);
  while (Date.now() < deadline) {
    const response = await fetch(`${MAILPIT_URL}/api/v1/search?query=${query}`);
    if (response.ok) {
      const { messages } = (await response.json()) as { messages: MailpitSummary[] };
      const match = messages.find((message) => subject.test(message.Subject));
      if (match) {
        const detail = await fetch(`${MAILPIT_URL}/api/v1/message/${match.ID}`);
        const { Text, HTML } = (await detail.json()) as { Text: string; HTML: string };
        return { text: Text, html: HTML };
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  throw new Error(`No email to ${to} matching ${subject} within ${timeoutMs} ms`);
}

/** Number of emails Mailpit holds for an address. */
export async function emailCount(to: string): Promise<number> {
  const query = encodeURIComponent(`to:"${to}"`);
  const response = await fetch(`${MAILPIT_URL}/api/v1/search?query=${query}`);
  const { messages } = (await response.json()) as { messages: MailpitSummary[] };
  return messages.length;
}

/** The first link in an email body, as a path on the app under test. */
export function linkFrom(text: string): string {
  const match = /https?:\/\/\S+/.exec(text);
  if (!match) throw new Error(`No link in email:\n${text}`);
  const url = new URL(match[0]);
  return `${url.pathname}${url.search}`;
}

export async function signUp(page: Page, input: { email: string; name?: string; password?: string }) {
  await page.goto("/sign-up");
  await page.getByLabel("Full name").fill(input.name ?? "Test User");
  await page.getByLabel("Work email").fill(input.email);
  await page.getByLabel("Password").fill(input.password ?? PASSWORD);
  await page.getByRole("button", { name: "Create account" }).click();
}

/** Registers a user and confirms the email through the real emailed link. */
export async function registerAndVerify(page: Page, email = uniqueEmail(), password = PASSWORD) {
  await signUp(page, { email, password });
  await expect(page).toHaveURL(/\/verify-email\?sent=1$/);

  const link = linkFrom(await waitForEmail(email, /Confirm your email/));
  await page.goto(link);
  await page.getByRole("button", { name: "Confirm my email" }).click();
  // Confirming signs the user in and lands on their (empty) organization list.
  await expect(page).toHaveURL(/\/organizations\?notice=verified$/);
  // Most tests continue from the account page.
  await page.goto("/account");
  await expect(page.getByTestId("account-email")).toHaveText(email);
  return { email, password, verificationLink: link };
}

export async function signIn(page: Page, email: string, password = PASSWORD) {
  // Straight after signing out, the sign-in page reloads itself once to throw
  // away the document that showed the previous user's data (SignedOutGuard).
  // A navigation started during that reload is interrupted by it, so wait for
  // the fresh document: the one that has never held private content.
  if (new URL(page.url(), "http://localhost").pathname === "/sign-in") {
    await page.waitForFunction(
      () =>
        (globalThis as Record<symbol, unknown>)[Symbol.for("nexus.documentHasShownPrivateContent")] !== true &&
        document.querySelector("[data-private-content]") === null,
    );
    await page.waitForLoadState("load");
  }
  await page.goto("/sign-in");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
}
