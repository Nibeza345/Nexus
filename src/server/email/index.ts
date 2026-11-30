import "server-only";

import { getServerEnv } from "@/lib/env";

import type { EmailMessage, Mailer } from "./mailer";
import { SmtpMailer } from "./smtp-mailer";

const globalForMailer = globalThis as typeof globalThis & {
  __nexusMailer?: Mailer;
};

/**
 * Wraps a transport so a delivery failure is logged with context but without
 * the message body, which can contain single-use tokens.
 */
function withSafeLogging(inner: Mailer): Mailer {
  return {
    async send(message: EmailMessage) {
      try {
        await inner.send(message);
      } catch (error) {
        console.error("[email] delivery failed", {
          subject: message.subject,
          reason: error instanceof Error ? error.message : "unknown error",
        });
        throw new Error("Email delivery failed");
      }
    },
  };
}

/** The application mailer. One instance per process, created on first use. */
export function mailer(): Mailer {
  if (!globalForMailer.__nexusMailer) {
    const env = getServerEnv();
    globalForMailer.__nexusMailer = withSafeLogging(
      new SmtpMailer({
        host: env.SMTP_HOST,
        port: env.SMTP_PORT,
        secure: env.SMTP_SECURE,
        user: env.SMTP_USER,
        password: env.SMTP_PASSWORD,
        from: env.EMAIL_FROM,
      }),
    );
  }
  return globalForMailer.__nexusMailer;
}
