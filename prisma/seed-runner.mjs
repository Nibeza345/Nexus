// Runs prisma/seed.ts: `npm run db:seed`.
//
// The seed calls the application's own services, which are TypeScript and use
// the `@/` path alias and the `server-only` marker. Vite (already installed,
// it is what the test runner is built on) loads them the same way the tests
// do; nothing is added to the project to run this.
import { existsSync } from "node:fs";
import { loadEnvFile } from "node:process";
import { fileURLToPath } from "node:url";

if (process.env.NODE_ENV === "production") {
  console.error("Refusing to seed demo data: NODE_ENV is production.");
  process.exit(1);
}
// Variables already set in the shell win over the file.
if (existsSync(".env")) loadEnvFile(".env");
if (!process.env.DATABASE_URL) {
  console.error("DATABASE_URL is not set. Copy .env.example to .env first.");
  process.exit(1);
}

const { createServer } = await import("vite");
const path = (relative) => fileURLToPath(new URL(relative, import.meta.url));

const server = await createServer({
  configFile: false,
  root: path("../"),
  logLevel: "error",
  appType: "custom",
  server: { middlewareMode: true, hmr: false, ws: false, watch: null },
  optimizeDeps: { noDiscovery: true, include: [] },
  resolve: {
    alias: {
      "@": path("../src"),
      "server-only": path("../tests/stubs/server-only.ts"),
    },
  },
});

let failed = false;
try {
  const { seedDemo, DEMO_PASSWORD } = await server.ssrLoadModule("/prisma/seed.ts");
  const { db } = await server.ssrLoadModule("/src/server/db/client.ts");
  try {
    const result = await seedDemo();
    console.log(
      result.created
        ? `Created the demo organization "${result.slug}".`
        : `The demo organization "${result.slug}" already exists. Nothing was changed.`,
    );
    console.log("\nDemo sign-in details (development only):\n");
    for (const person of result.people) console.log(`  ${person.role.padEnd(9)} ${person.email.padEnd(34)} ${person.name}`);
    console.log(`\n  Password for all of them: ${DEMO_PASSWORD}\n`);
  } finally {
    await db().$disconnect();
  }
} catch (error) {
  failed = true;
  console.error("Seeding failed:", error instanceof Error ? `${error.name}: ${error.message}` : error);
} finally {
  await server.close();
}
process.exit(failed ? 1 : 0);
