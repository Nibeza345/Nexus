import "server-only";

import { headers } from "next/headers";

import { authHandler } from "@/server/auth";
import { CLIENT_IP_HEADER } from "@/server/auth/client-ip";

/**
 * The client address of the current request, as established by the
 * configured trust model (see src/server/auth/client-ip.ts), or null when it
 * cannot be established. Never read a forwarded header directly: this is the
 * only place application code obtains a client address.
 */
export async function requestClientIp(): Promise<string | null> {
  const attributed = authHandler().attribute(await headers());
  return attributed.get(CLIENT_IP_HEADER);
}
