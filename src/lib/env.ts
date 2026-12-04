import { z } from "zod";

import { isValidCidr } from "./ip";

/**
 * Server-side environment contract.
 *
 * Every variable the server reads is declared here, so a misconfigured
 * deployment fails with one readable message instead of an undefined value
 * surfacing deep inside a request.
 */

/**
 * The AUTH_SECRET shipped in .env.example. Fine for local development,
 * refused in production so a copied template can never sign real sessions.
 */
export const EXAMPLE_AUTH_SECRET =
  "dev-only-secret-change-me-0000000000000000000000";

/** Development defaults for email: the Mailpit container in docker-compose.yml. */
export const DEV_SMTP = {
  host: "localhost",
  port: 1026,
  from: "NEXUS <no-reply@nexus.localhost>",
} as const;

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** Headers NEXUS writes or reads itself; an operator must not repurpose them. */
const RESERVED_HEADERS = new Set(["x-nexus-client-ip", "x-nexus-proxy-secret"]);

export const serverEnvSchema = z
  .object({
    NODE_ENV: z
      .enum(["development", "test", "production"])
      .default("development"),
    APP_URL: z
      .url("APP_URL must be a full URL, e.g. http://localhost:3000")
      .refine((value) => !value.endsWith("/"), "APP_URL must not end with a slash")
      .default("http://localhost:3000"),
    DATABASE_URL: z
      .string({ error: "DATABASE_URL is required" })
      .regex(
        /^postgres(ql)?:\/\/.+/,
        "DATABASE_URL must be a postgresql:// connection string",
      ),
    /**
     * Signs session cookies and email-verification tokens. Rotating it signs
     * everyone out and invalidates outstanding verification links.
     */
    AUTH_SECRET: z
      .string({ error: "AUTH_SECRET is required (generate one with: openssl rand -base64 32)" })
      .min(32, "AUTH_SECRET must be at least 32 characters"),
    /**
     * How the client's IP address is determined (for per-client rate limits
     * and the device list). See src/server/auth/client-ip.ts and
     * docs/authentication.md, "Client IP and reverse proxies".
     *
     * Next.js forwards whatever a client sends in X-Forwarded-For, so the
     * header is only meaningful when something in front of the app controls
     * it. These three settings describe that something. In production at
     * least one of them must be set: the app refuses to start otherwise.
     *
     * AUTH_IP_HEADER: the header the proxy or platform writes the client
     * address to. Defaults to x-forwarded-for.
     */
    AUTH_IP_HEADER: z
      .string()
      .toLowerCase()
      .regex(/^[a-z0-9-]+$/, "AUTH_IP_HEADER must be a header name")
      .refine(
        (name) => !RESERVED_HEADERS.has(name),
        "AUTH_IP_HEADER must not be one of NEXUS's internal headers",
      )
      .optional(),
    /**
     * AUTH_TRUSTED_PROXIES: comma-separated IPs or CIDR ranges of proxies
     * whose own addresses may appear in the header. The client is then the
     * right-most entry that is not one of them, so entries a client forged
     * in front are ignored.
     */
    AUTH_TRUSTED_PROXIES: z
      .string()
      .optional()
      .transform((value) =>
        (value ?? "").split(",").map((entry) => entry.trim()).filter(Boolean),
      )
      .refine(
        (entries) => entries.every(isValidCidr),
        "AUTH_TRUSTED_PROXIES must be comma-separated IP addresses or CIDR ranges",
      ),
    /**
     * AUTH_PROXY_SECRET: a secret the proxy sends in X-Nexus-Proxy-Secret.
     * The IP header is then believed only on requests carrying it. This is
     * the only setting that protects against a client reaching the app
     * directly, bypassing the proxy.
     */
    AUTH_PROXY_SECRET: z
      .string()
      .min(32, "AUTH_PROXY_SECRET must be at least 32 characters")
      .optional(),
    SMTP_HOST: z.string().optional(),
    SMTP_PORT: z.coerce
      .number("SMTP_PORT must be a number")
      .int()
      .min(1)
      .max(65535)
      .optional(),
    SMTP_USER: z.string().optional(),
    SMTP_PASSWORD: z.string().optional(),
    /** "true" for implicit TLS (port 465). STARTTLS is negotiated otherwise. */
    SMTP_SECURE: z.enum(["true", "false"], "SMTP_SECURE must be true or false").default("false"),
    EMAIL_FROM: z
      .string()
      .regex(/@/, "EMAIL_FROM must contain an email address")
      .optional(),
  })
  .superRefine((env, context) => {
    if (Boolean(env.SMTP_USER) !== Boolean(env.SMTP_PASSWORD)) {
      context.addIssue({
        code: "custom",
        path: ["SMTP_USER"],
        message: "SMTP_USER and SMTP_PASSWORD must be set together",
      });
    }

    if (env.NODE_ENV !== "production") return;

    if (env.AUTH_SECRET === EXAMPLE_AUTH_SECRET) {
      context.addIssue({
        code: "custom",
        path: ["AUTH_SECRET"],
        message: "AUTH_SECRET must not be the example value in production",
      });
    }

    // Session cookies are only marked Secure over https. Plain http is
    // tolerated on localhost so a production build can be run and tested
    // locally, and nowhere else.
    const url = new URL(env.APP_URL);
    if (url.protocol !== "https:" && !LOCAL_HOSTS.has(url.hostname)) {
      context.addIssue({
        code: "custom",
        path: ["APP_URL"],
        message: "APP_URL must use https in production",
      });
    }

    // The operator must say how the client address is determined. Without
    // that, a forwarded header is client input and rate limits would be
    // keyed on whatever an attacker chose to send. Refusing to start is the
    // safe failure. (Not required on localhost, where there is no proxy.)
    const declaresClientIpSource =
      env.AUTH_IP_HEADER !== undefined ||
      env.AUTH_TRUSTED_PROXIES.length > 0 ||
      env.AUTH_PROXY_SECRET !== undefined;
    if (!declaresClientIpSource && !LOCAL_HOSTS.has(url.hostname)) {
      context.addIssue({
        code: "custom",
        path: ["AUTH_TRUSTED_PROXIES"],
        message:
          "production needs a client IP source: set AUTH_PROXY_SECRET, AUTH_TRUSTED_PROXIES or AUTH_IP_HEADER (see docs/authentication.md: Client IP and reverse proxies)",
      });
    }

    // No silent fallback to the development mail catcher in production.
    for (const name of ["SMTP_HOST", "SMTP_PORT", "EMAIL_FROM"] as const) {
      if (env[name] === undefined) {
        context.addIssue({
          code: "custom",
          path: [name],
          message: `${name} is required in production`,
        });
      }
    }
  })
  .transform((env) => ({
    ...env,
    AUTH_IP_HEADER: env.AUTH_IP_HEADER ?? "x-forwarded-for",
    SMTP_HOST: env.SMTP_HOST ?? DEV_SMTP.host,
    SMTP_PORT: env.SMTP_PORT ?? DEV_SMTP.port,
    SMTP_SECURE: env.SMTP_SECURE === "true",
    EMAIL_FROM: env.EMAIL_FROM ?? DEV_SMTP.from,
  }));

export type ServerEnv = z.infer<typeof serverEnvSchema>;

export class EnvValidationError extends Error {
  constructor(readonly issues: readonly string[]) {
    super(
      `Invalid environment configuration:\n${issues
        .map((issue) => `  - ${issue}`)
        .join("\n")}\nSee .env.example for the expected variables.`,
    );
    this.name = "EnvValidationError";
  }
}

/** Pure parser, separated from `process.env` so it can be unit tested. */
export function parseServerEnv(
  source: Record<string, string | undefined>,
): ServerEnv {
  // `NAME=` in a .env file yields an empty string; treat it as "not set".
  const present = Object.fromEntries(
    Object.entries(source).filter(([, value]) => value !== undefined && value !== ""),
  );
  const result = serverEnvSchema.safeParse(present);
  if (!result.success) {
    throw new EnvValidationError(
      result.error.issues.map(
        (issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`,
      ),
    );
  }
  return result.data;
}

let cached: ServerEnv | undefined;

/**
 * Validated server environment. Evaluated on first use rather than at import
 * time, so `next build` does not need runtime secrets such as DATABASE_URL.
 *
 * Server-only by convention: never import this from a Client Component.
 */
export function getServerEnv(): ServerEnv {
  cached ??= parseServerEnv(process.env);
  return cached;
}
