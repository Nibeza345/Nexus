import {
  attributeRequest,
  createClientIpResolver,
  type ClientIpConfig,
  type ClientIpResolver,
} from "./client-ip";

export interface AuthHandler {
  /** Handles an auth HTTP request after attributing it to a client address. */
  (request: Request): Promise<Response>;
  /** The same attribution, for code that calls `auth.api` with headers. */
  attribute(headers: Headers): Headers;
}

/** Auth request bodies are small JSON documents. Anything larger is refused. */
const MAX_BODY_BYTES = 64 * 1024;

/**
 * The only door into Better Auth's HTTP handler.
 *
 * Every request, whether it arrives on `/api/auth/*` or is dispatched from a
 * Server Action, passes through here first, so the client address Better
 * Auth sees is always the one NEXUS resolved and never one the client chose.
 */
export function createAuthHandler(
  auth: { handler: (request: Request) => Promise<Response> },
  config: ClientIpConfig,
): AuthHandler {
  const resolve: ClientIpResolver = createClientIpResolver(config);

  const handle = async (request: Request): Promise<Response> => {
    const headers = attributeRequest(request.headers, resolve);

    // Build a plain Request rather than cloning the incoming one: the
    // framework's request object does not survive `new Request(request, …)`.
    // The body is read once, with a size cap, and passed on as bytes.
    let body: ArrayBuffer | undefined;
    if (request.method !== "GET" && request.method !== "HEAD") {
      const declared = Number(request.headers.get("content-length") ?? 0);
      if (declared > MAX_BODY_BYTES) return tooLarge();
      body = await request.arrayBuffer();
      if (body.byteLength > MAX_BODY_BYTES) return tooLarge();
      // The original length no longer describes a re-created body.
      headers.delete("content-length");
    }

    return auth.handler(new Request(request.url, { method: request.method, headers, body }));
  };

  return Object.assign(handle, {
    attribute: (headers: Headers) => attributeRequest(headers, resolve),
  });
}

function tooLarge(): Response {
  return Response.json(
    { message: "Request body too large." },
    { status: 413, headers: { "Cache-Control": "no-store" } },
  );
}
