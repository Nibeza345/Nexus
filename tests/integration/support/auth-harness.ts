import { randomInt, randomUUID } from "node:crypto";

import { PrismaPg } from "@prisma/adapter-pg";
import { betterAuth } from "better-auth";

import { PrismaClient } from "@/generated/prisma/client";
import type { ClientIpConfig } from "@/server/auth/client-ip";
import { createAuthHandler, type AuthHandler } from "@/server/auth/handler";
import {
  AUTH_BASE_PATH,
  createAuthOptions,
  type AuthDependencies,
} from "@/server/auth/options";
import { MemoryMailer } from "@/server/email/mailer";

import { resolveTestDatabaseUrl } from "./test-database";

export const TEST_SECRET = "integration-test-secret-0123456789-abcdefghij";
export const DEV_URL = "http://localhost:3000";
export const PROD_URL = "https://nexus.example.com";
export const STRONG_PASSWORD = "correct horse battery staple";

export function createTestPrisma(): PrismaClient {
  return new PrismaClient({
    adapter: new PrismaPg({ connectionString: resolveTestDatabaseUrl() }),
  });
}

export interface LogEntry {
  level: string;
  message: string;
  args: unknown[];
}

export type TestAuthOverrides = Partial<Omit<AuthDependencies, "prisma" | "mailer">> & {
  /** How the client address is determined. Defaults to the development model. */
  clientIp?: Partial<ClientIpConfig>;
};

/**
 * A Better Auth instance built from the real NEXUS configuration, pointed at
 * the test database, with an in-memory mailer and captured logs. Requests
 * enter through `createAuthHandler`, exactly as they do in the application.
 */
export function createTestAuth(prisma: PrismaClient, overrides: TestAuthOverrides = {}) {
  const { clientIp, ...deps } = overrides;
  const mailer = new MemoryMailer();
  const logs: LogEntry[] = [];
  const appUrl = deps.appUrl ?? DEV_URL;
  const auth = betterAuth(
    createAuthOptions({
      prisma,
      mailer,
      appUrl,
      secret: TEST_SECRET,
      rateLimit: { enabled: false },
      log: (level, message, ...args) => logs.push({ level, message, args }),
      ...deps,
    }),
  );
  const handler = createAuthHandler(auth, {
    header: "x-forwarded-for",
    trustedProxies: [],
    ...clientIp,
  });
  /** What the confirmation page's Server Action does: a server-side call. */
  const confirmEmail = (token: string, headers: Headers) =>
    auth.api.verifyEmail({ query: { token }, headers: handler.attribute(headers), asResponse: true });

  return {
    auth,
    handler,
    mailer,
    logs,
    appUrl,
    client: () => new AuthClient(handler, appUrl, confirmEmail),
  };
}

export type TestAuth = ReturnType<typeof createTestAuth>;

export interface AuthResponse {
  status: number;
  /** Parsed JSON body, or the raw text when it is not JSON. */
  body: unknown;
  raw: string;
  headers: Headers;
  setCookies: string[];
}

/**
 * A browser-like client: sends requests through the public HTTP handler (the
 * only path on which origin checks and rate limiting apply) and keeps cookies
 * between calls.
 */
export class AuthClient {
  readonly cookies = new Map<string, string>();
  /** Each client is a distinct "machine" unless a test sets this. */
  ip = randomIp();
  userAgent = "nexus-integration-test";

  constructor(
    private readonly handler: AuthHandler,
    private readonly appUrl: string,
    private readonly confirmEmail: (token: string, headers: Headers) => Promise<Response>,
  ) {}

  get cookieHeader(): string {
    return [...this.cookies].map(([name, value]) => `${name}=${value}`).join("; ");
  }

  private headersFor(extra: Record<string, string> = {}): Headers {
    const headers = new Headers({
      origin: this.appUrl,
      "x-forwarded-for": this.ip,
      "user-agent": this.userAgent,
      ...extra,
    });
    // An empty value means "do not send this header at all".
    for (const [name, value] of [...headers]) if (value === "") headers.delete(name);
    if (this.cookies.size > 0 && !headers.has("cookie")) {
      headers.set("cookie", this.cookieHeader);
    }
    return headers;
  }

  async request(
    method: "GET" | "POST",
    path: string,
    options: { body?: unknown; headers?: Record<string, string> } = {},
  ): Promise<AuthResponse> {
    const headers = this.headersFor(options.headers);
    if (options.body !== undefined) headers.set("content-type", "application/json");

    return this.absorb(
      await this.handler(
        new Request(`${this.appUrl}${AUTH_BASE_PATH}${path}`, {
          method,
          headers,
          body: options.body === undefined ? undefined : JSON.stringify(options.body),
          redirect: "manual",
        }),
      ),
    );
  }

  post(path: string, body: unknown = {}, headers?: Record<string, string>) {
    return this.request("POST", path, { body, headers });
  }

  get(path: string, headers?: Record<string, string>) {
    return this.request("GET", path, { headers });
  }

  /**
   * Confirms an email the way the application does: server-side, as the
   * result of the user pressing the button. There is no HTTP route for it.
   */
  async verifyEmail(token: string): Promise<AuthResponse> {
    return this.absorb(await this.confirmEmail(token, this.headersFor()));
  }

  private async absorb(response: Response): Promise<AuthResponse> {
    const setCookies = response.headers.getSetCookie();
    for (const cookie of setCookies) {
      const [pair = "", ...attributes] = cookie.split(";");
      const separator = pair.indexOf("=");
      const name = pair.slice(0, separator).trim();
      const value = pair.slice(separator + 1).trim();
      const expired = attributes.some((attribute) => /^\s*max-age=0\s*$/i.test(attribute));
      if (expired || value === "") this.cookies.delete(name);
      else this.cookies.set(name, value);
    }

    const raw = await response.text();
    let body: unknown = raw;
    try {
      body = JSON.parse(raw);
    } catch {
      // Not JSON (e.g. an empty redirect body).
    }
    return { status: response.status, body, raw, headers: response.headers, setCookies };
  }

  /** The session token as stored in the database (the cookie is `token.signature`). */
  sessionToken(cookieName: string): string | undefined {
    const value = this.cookies.get(cookieName);
    return value ? decodeURIComponent(value).split(".")[0] : undefined;
  }
}

export function randomIp(): string {
  return `10.${randomInt(1, 255)}.${randomInt(0, 255)}.${randomInt(1, 255)}`;
}

/** A public-looking address, for tests that declare 10.0.0.0/8 as proxies. */
export function randomPublicIp(): string {
  return `203.0.113.${randomInt(1, 255)}`;
}

export function uniqueEmail(prefix = "user"): string {
  return `${prefix}-${randomUUID().replaceAll("-", "").slice(0, 12)}@example.test`;
}

/** Pulls the `token` query parameter out of the link in an email body. */
export function tokenFromEmail(text: string | undefined): string {
  const match = /https?:\/\/\S+/.exec(text ?? "");
  const token = match ? new URL(match[0]).searchParams.get("token") : null;
  if (!token) throw new Error(`No token link found in email:\n${text}`);
  return token;
}

/** Registers and verifies a user, returning a signed-in client. */
export async function registerVerifiedUser(
  harness: TestAuth,
  input: { email?: string; password?: string; name?: string } = {},
) {
  const email = input.email ?? uniqueEmail();
  const password = input.password ?? STRONG_PASSWORD;
  const client = harness.client();

  const signUp = await client.post("/sign-up/email", {
    name: input.name ?? "Test User",
    email,
    password,
  });
  if (signUp.status !== 200) throw new Error(`sign-up failed: ${signUp.status} ${signUp.raw}`);

  const token = tokenFromEmail(harness.mailer.lastTo(email)?.text);
  const verify = await client.verifyEmail(token);
  if (verify.status !== 200) throw new Error(`verify failed: ${verify.status} ${verify.raw}`);

  return { client, email, password, verificationToken: token };
}
