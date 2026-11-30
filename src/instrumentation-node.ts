import { EnvValidationError, getServerEnv } from "@/lib/env";

/**
 * Validates the environment when the server starts, so a misconfigured
 * deployment stops immediately with a readable message instead of starting
 * and then failing on the first request that needs a setting. This is what
 * makes rules such as "production must declare a client IP source" fail
 * safe rather than fail late.
 */
export function validateEnvironmentAtStartup(): void {
  // `next build` has no runtime configuration and must not need any.
  if (process.env.NEXT_PHASE === "phase-production-build") return;

  try {
    getServerEnv();
  } catch (error) {
    console.error(
      error instanceof EnvValidationError
        ? `\n${error.message}\n`
        : "Environment validation failed unexpectedly.",
    );
    process.exit(1);
  }
}
