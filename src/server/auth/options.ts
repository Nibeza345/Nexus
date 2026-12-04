import "server-only";

import type { BetterAuthOptions } from "better-auth";
import { prismaAdapter } from "better-auth/adapters/prisma";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { nextCookies } from "better-auth/next-js";

import type { PrismaClient } from "@/generated/prisma/client";
import { normalizeDisplayName } from "@/lib/display-name";
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from "@/lib/password-policy";
import type { EmailMessage, Mailer } from "@/server/email/mailer";

import { CLIENT_IP_HEADER } from "./client-ip";
import {
  existingAccountEmail,
  passwordChangedEmail,
  passwordResetEmail,
  verificationEmail,
} from "./emails";
import { hashPassword, verifyPassword } from "./password";

export const AUTH_BASE_PATH = "/api/auth";
export const COOKIE_PREFIX = "nexus";

/**
 * Better Auth routes that are not reachable over HTTP at all.
 *
 * `/verify-email` is replaced by a Server Action (see below). The other two
 * are account operations NEXUS does not offer: changing the sign-in address
 * and deleting the account. Better Auth already refuses both while they are
 * not configured; listing them here makes that a property of this file
 * rather than of a library default, so neither can start working by
 * accident.
 */
export const DISABLED_PATHS = ["/verify-email", "/change-email", "/delete-user"] as const;

const MINUTE = 60;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export const SESSION_LIFETIME_SECONDS = 7 * DAY;
export const TOKEN_LIFETIME_SECONDS = HOUR;

/**
 * Rate limits per client IP and path, enforced in PostgreSQL so they hold
 * across instances. `window` is in seconds.
 */
export const RATE_LIMIT_RULES = {
  default: { window: MINUTE, max: 100 },
  "/sign-in/email": { window: MINUTE, max: 5 },
  "/sign-up/email": { window: 10 * MINUTE, max: 5 },
  "/request-password-reset": { window: 10 * MINUTE, max: 3 },
  "/reset-password": { window: 10 * MINUTE, max: 5 },
  "/send-verification-email": { window: 10 * MINUTE, max: 3 },
  "/change-password": { window: 10 * MINUTE, max: 5 },
  // Editing a profile is rare. A tight limit costs a person nothing and
  // stops the endpoint being used to churn a name that others see.
  "/update-user": { window: 10 * MINUTE, max: 10 },
} as const;

export interface AuthDependencies {
  prisma: PrismaClient;
  mailer: Mailer;
  /** Public origin of the app, e.g. https://nexus.example.com (no trailing slash). */
  appUrl: string;
  secret: string;
  /** Defaults to on. Only tests that are not about rate limiting turn it off. */
  rateLimit?: {
    enabled?: boolean;
    /** Replaces individual rules, e.g. to make a limit reachable in a test. */
    rules?: Partial<Record<keyof typeof RATE_LIMIT_RULES, { window: number; max: number }>>;
  };
  /**
   * Whether password reset and password change run in a database
   * transaction. Always true in the application; exposed only so a test can
   * demonstrate what the setting protects against.
   */
  transactional?: boolean;
  /** Receives Better Auth's log output. Defaults to the console. */
  log?: (level: "debug" | "info" | "warn" | "error", message: string, ...args: unknown[]) => void;
}

/**
 * The single place NEXUS configures Better Auth. A factory rather than a
 * constant so the integration tests run this exact configuration against the
 * test database with an in-memory mailer.
 *
 * Better Auth owns identity only: credentials, sessions, verification and
 * reset. Organizations, membership and permissions are NEXUS code.
 */
export function createAuthOptions(deps: AuthDependencies) {
  const { default: defaultRule, ...pathRules } = {
    ...RATE_LIMIT_RULES,
    ...deps.rateLimit?.rules,
  };
  const secureCookies = deps.appUrl.startsWith("https://");

  // An email that cannot be delivered must not change the HTTP response:
  // otherwise "sign-up failed" versus "sign-up succeeded" would reveal
  // whether an address already had an account. The mailer logs the failure;
  // the user can ask for the email again.
  const deliver = async (message: EmailMessage) => {
    try {
      await deps.mailer.send(message);
    } catch {
      // Already logged by the mailer, without the message body.
    }
  };

  return {
    appName: "NEXUS",
    baseURL: deps.appUrl,
    basePath: AUTH_BASE_PATH,
    secret: deps.secret,
    trustedOrigins: [deps.appUrl],
    telemetry: { enabled: false },
    ...(deps.log ? { logger: { log: deps.log } } : {}),

    database: prismaAdapter(deps.prisma, {
      provider: "postgresql",
      // Off by default in Better Auth. With it, a password reset consumes its
      // token, revokes sessions and writes the new hash atomically.
      transaction: deps.transactional ?? true,
    }),

    advanced: {
      // "uuid" + a PostgreSQL adapter means Better Auth supplies no id and
      // Prisma's @default(uuid(7)) generates it, like every other table.
      database: { generateId: "uuid" },
      cookiePrefix: COOKIE_PREFIX,
      // Explicit rather than inferred: Secure cookies (and the __Secure-
      // name prefix) exactly when the app is served over https.
      useSecureCookies: secureCookies,
      defaultCookieAttributes: { httpOnly: true, sameSite: "lax", path: "/" },
      // Stated explicitly because Better Auth otherwise switches both checks
      // off when NODE_ENV is "test", which would leave them untested. They
      // are on in every environment.
      disableOriginCheck: false,
      disableCSRFCheck: false,
      ipAddress: {
        // Better Auth reads the client address from this header and nothing
        // else. NEXUS resolves the address itself (client-ip.ts) and is the
        // only writer of the header: `createAuthHandler` strips any value a
        // client sent before the request reaches Better Auth.
        ipAddressHeaders: [CLIENT_IP_HEADER],
      },
    },

    // Email verification must happen on the confirmation page's POST. Better
    // Auth's own endpoint for it is a GET that verifies the address and
    // starts a session, which a mail scanner could trigger just by fetching a
    // URL. The route is switched off; the Server Action calls the same logic
    // server-side through `auth.api.verifyEmail`.
    disabledPaths: [...DISABLED_PATHS],

    session: {
      expiresIn: SESSION_LIFETIME_SECONDS,
      // Sliding expiry: extended at most once a day while in use.
      updateAge: DAY,
      // No cookie cache: every request checks the database, so revoking a
      // session takes effect immediately.
      cookieCache: { enabled: false },
    },

    emailAndPassword: {
      enabled: true,
      // No session until the address is verified. This also makes a sign-up
      // with an existing email indistinguishable from a new one.
      requireEmailVerification: true,
      autoSignIn: false,
      minPasswordLength: PASSWORD_MIN_LENGTH,
      maxPasswordLength: PASSWORD_MAX_LENGTH,
      password: { hash: hashPassword, verify: verifyPassword },
      resetPasswordTokenExpiresIn: TOKEN_LIFETIME_SECONDS,
      revokeSessionsOnPasswordReset: true,
      sendResetPassword: async ({ user, token }) => {
        await deliver(
          passwordResetEmail({ to: user.email, name: user.name, appUrl: deps.appUrl, token }),
        );
      },
      onPasswordReset: async ({ user }) => {
        await deliver(passwordChangedEmail({ to: user.email, name: user.name }));
      },
      onExistingUserSignUp: async ({ user }) => {
        await deliver(
          existingAccountEmail({ to: user.email, name: user.name, appUrl: deps.appUrl }),
        );
      },
    },

    emailVerification: {
      sendOnSignUp: true,
      expiresIn: TOKEN_LIFETIME_SECONDS,
      autoSignInAfterVerification: true,
      sendVerificationEmail: async ({ user, token }) => {
        await deliver(
          verificationEmail({ to: user.email, name: user.name, appUrl: deps.appUrl, token }),
        );
      },
    },

    // Password-reset tokens are stored as SHA-256 digests. (Email
    // verification tokens are signed JWTs and are not stored at all.)
    verification: { storeIdentifier: "hashed" },

    rateLimit: {
      enabled: deps.rateLimit?.enabled ?? true,
      storage: "database",
      window: defaultRule.window,
      max: defaultRule.max,
      customRules: pathRules,
    },

    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        // Changing a password always signs out every other session. The
        // endpoint treats that as an optional client flag, so it is forced
        // here where a caller cannot leave it out.
        if (ctx.path === "/change-password") {
          return {
            context: { ...ctx, body: { ...ctx.body, revokeOtherSessions: true } },
          };
        }
        // A profile update changes the display name and nothing else. Better
        // Auth's endpoint would also accept an image address and any other
        // user field a future version adds. A request that carries anything
        // besides a valid name is refused outright: a hook's returned body is
        // merged into the original, not substituted for it, so extra fields
        // cannot be dropped here, only rejected. This is enforced here, not
        // only in the account form, because the endpoint is reachable
        // directly over HTTP by anyone with a session.
        if (ctx.path === "/update-user") {
          const body: unknown = ctx.body;
          const fields = typeof body === "object" && body !== null && !Array.isArray(body) ? (body as Record<string, unknown>) : null;
          const name = fields !== null && Object.keys(fields).every((key) => key === "name") ? normalizeDisplayName(fields.name) : null;
          if (name === null) throw new APIError("BAD_REQUEST", { code: "VALIDATION_ERROR", message: "Invalid profile update" });
          return { context: { ...ctx, body: { name } } };
        }
        // Sign-up stores the same display name, so the same rule applies to
        // a registration sent straight to this endpoint, past the form. The
        // check does not depend on whether the address is already
        // registered, so its outcome says nothing about that. A picture
        // address is refused for the reason given above: NEXUS has no
        // profile pictures.
        if (ctx.path === "/sign-up/email") {
          const body: unknown = ctx.body;
          const fields = typeof body === "object" && body !== null && !Array.isArray(body) ? (body as Record<string, unknown>) : null;
          const name = fields !== null && !("image" in fields) ? normalizeDisplayName(fields.name) : null;
          if (name === null) throw new APIError("BAD_REQUEST", { code: "VALIDATION_ERROR", message: "Invalid name" });
          return { context: { ...ctx, body: { ...fields, name } } };
        }
      }),
    },

    // Must stay last: lets Server Actions that call auth.api set cookies.
    plugins: [nextCookies()],
  } satisfies BetterAuthOptions;
}
