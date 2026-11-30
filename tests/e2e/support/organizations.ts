import { randomUUID } from "node:crypto";

import type { Browser, BrowserContext, Page } from "@playwright/test";

import { MAILPIT_URL } from "./environment.mjs";
import { expect, linkFrom, PASSWORD, randomIp, uniqueEmail, waitForEmail } from "./fixtures";

/** Helpers shared by the organization-level specs. */

export const NOT_FOUND = "Page not found";
export const RATE_LIMITED = "You are doing that too often. Wait a while and try again.";

export const freshSlug = (prefix = "acme") => `${prefix}-${randomUUID().replaceAll("-", "").slice(0, 10)}`;

export async function createOrganization(page: Page, name: string, slug = freshSlug()) {
  await page.goto("/organizations/new");
  await page.getByLabel("Organization name").fill(name);
  await page.getByLabel("Address").fill(slug);
  await page.getByRole("button", { name: "Create organization" }).click();
  await expect(page).toHaveURL(new RegExp(`/${slug}\\?notice=created$`));
  return slug;
}

export interface Visitor {
  context: BrowserContext;
  page: Page;
  email: string;
  name: string;
}

/** A browser context of its own, presenting its own client address. */
export async function newVisitor(browser: Browser, ip = randomIp()) {
  const context = await browser.newContext({ extraHTTPHeaders: { "x-forwarded-for": ip } });
  return { context, page: await context.newPage() };
}

/** Registers `email` in a context and confirms it through the emailed link. */
export async function registerIn(page: Page, name: string, email: string) {
  await page.goto("/sign-up");
  await page.getByLabel("Full name").fill(name);
  await page.getByLabel("Work email").fill(email);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page).toHaveURL(/\/verify-email\?sent=1$/);
  await page.goto(linkFrom(await waitForEmail(email, /Confirm your email/)));
  await page.getByRole("button", { name: "Confirm my email" }).click();
  await expect(page).toHaveURL(/\/organizations\?notice=verified$/);
}

/** A second signed-in, verified user in their own browser context. */
export async function newUser(
  browser: Browser,
  name: string,
  email = uniqueEmail(name.toLowerCase().replaceAll(" ", "-")),
): Promise<Visitor> {
  const { context, page } = await newVisitor(browser);
  await registerIn(page, name, email);
  return { context, page, email, name };
}

/** Paths of the invitation links in every invitation email sent to an address, oldest first. */
export async function invitationLinks(to: string, expected: number, timeoutMs = 20_000): Promise<string[]> {
  const deadline = Date.now() + timeoutMs;
  const query = encodeURIComponent(`to:"${to}" subject:"invited you to"`);
  for (;;) {
    const response = await fetch(`${MAILPIT_URL}/api/v1/search?query=${query}`);
    const { messages } = (await response.json()) as { messages: { ID: string; Created: string }[] };
    if (messages.length >= expected) {
      const links: string[] = [];
      for (const message of messages.sort((a, b) => a.Created.localeCompare(b.Created))) {
        const detail = await fetch(`${MAILPIT_URL}/api/v1/message/${message.ID}`);
        links.push(linkFrom(((await detail.json()) as { Text: string }).Text));
      }
      return links;
    }
    if (Date.now() > deadline) throw new Error(`Expected ${expected} invitation emails to ${to}, found ${messages.length}`);
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
}

/** Fills and submits the invite form on the members page. */
export async function sendInvitation(page: Page, slug: string, email: string, role: string) {
  await page.goto(`/${slug}/members`);
  const form = page.getByTestId("invite-form");
  await form.getByLabel("Email address").fill(email);
  await form.getByLabel("Role").selectOption(role);
  await form.getByRole("button", { name: "Send invitation" }).click();
}

/** Invites through the UI and returns the emailed link (a path with the token). */
export async function inviteAndGetLink(page: Page, slug: string, email: string, role: string): Promise<string> {
  await sendInvitation(page, slug, email, role);
  await expect(page).toHaveURL(new RegExp(`/${slug}/members\\?notice=invitation-sent$`));
  const [link] = await invitationLinks(email, 1);
  return link!;
}

/** Replaces a context's session with another context's, as if a different user were now signed in. */
export async function becomeUser(target: BrowserContext, source: BrowserContext) {
  await target.clearCookies();
  await target.addCookies(await source.cookies());
}

export interface CapturedAction {
  url: string;
  headers: Record<string, string>;
  body: string;
}

/**
 * Records the next Server Action POST a page sends to `path`, so it can be
 * replayed by someone else: what an attacker who has seen one legitimate
 * request can always do, whether or not their own page shows the form.
 */
export async function captureAction(page: Page, path: string, trigger: () => Promise<void>): Promise<CapturedAction> {
  const sent = page.waitForRequest(
    (request) => request.method() === "POST" && new URL(request.url()).pathname === path && !!request.headers()["next-action"],
  );
  await trigger();
  const request = await sent;
  return { url: request.url(), headers: await request.allHeaders(), body: request.postData() ?? "" };
}

/** Sends a captured action with another context's cookies, optionally rewriting form fields. */
export async function replayAction(
  context: BrowserContext,
  captured: CapturedAction,
  fields: Record<string, string> = {},
  path?: string,
) {
  let body = captured.body;
  for (const [name, value] of Object.entries(fields)) {
    const field = new RegExp(`(name="(?:_?\\d+_)?${name}"\\r\\n\\r\\n)[^\\r]*`);
    if (!field.test(body)) throw new Error(`The captured action has no field "${name}"`);
    body = body.replace(field, `$1${value}`);
  }
  const url = new URL(captured.url);
  if (path) url.pathname = path;
  return context.request.post(url.toString(), {
    headers: {
      "content-type": captured.headers["content-type"]!,
      "next-action": captured.headers["next-action"]!,
      accept: captured.headers.accept ?? "text/x-component",
      origin: url.origin,
    },
    data: Buffer.from(body, "utf8"),
    maxRedirects: 0,
  });
}
