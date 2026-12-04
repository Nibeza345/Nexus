import { authHandler } from "@/server/auth";
import { logServerError } from "@/lib/error-report";

/**
 * Better Auth's HTTP endpoints (sign-in, sign-up, sessions, password reset).
 *
 * The NEXUS UI reaches the same handler in-process through `dispatchAuth()`;
 * this route exposes it over HTTP. Both paths go through `authHandler()`, so
 * they share client-address attribution, rate limits, origin checks and
 * hooks. Email verification is deliberately not available here.
 */
async function handle(request: Request): Promise<Response> {
  try {
    return await authHandler()(request);
  } catch (error) {
    // Last line of defence: never let an exception's message or stack become
    // a response body.
    logServerError("auth", { endpoint: new URL(request.url).pathname }, error);
    return Response.json(
      { message: "Something went wrong." },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  }
}

export { handle as GET, handle as POST };
