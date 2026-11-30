/**
 * Runs once when the server starts, before it accepts requests.
 *
 * The Node.js-only work lives in a separate module, imported conditionally,
 * as Next.js also compiles this file for runtimes without Node APIs.
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { validateEnvironmentAtStartup } = await import("./instrumentation-node");
    validateEnvironmentAtStartup();
  }
}
