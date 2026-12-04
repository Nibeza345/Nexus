import type { NextConfig } from "next";

import { securityHeaders } from "./src/lib/security-headers";

const production = process.env.NODE_ENV === "production";

const nextConfig: NextConfig = {
  cacheComponents: true,
  partialPrefetching: true,
  // A self-contained server (`.next/standalone`) is produced only when the
  // container image is built (see Dockerfile). `npm run build` followed by
  // `npm run start` keeps the conventional output.
  output: process.env.NEXT_OUTPUT === "standalone" ? "standalone" : undefined,
  // Native addon: must be required at runtime, not bundled.
  serverExternalPackages: ["@node-rs/argon2"],
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
  async headers() {
    return [
      {
        // Every response: the Content-Security-Policy, the Permissions-Policy
        // and the rest of src/lib/security-headers.ts.
        source: "/:path*",
        headers: securityHeaders(production),
      },
      {
        // These pages carry a single-use token in the query string. Never
        // send the URL to another site as a referrer.
        source: "/:page(verify-email|reset-password|invite)",
        headers: [{ key: "Referrer-Policy", value: "no-referrer" }],
      },
    ];
  },
};

export default nextConfig;
