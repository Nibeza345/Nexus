import { existsSync } from "node:fs";
import { loadEnvFile } from "node:process";
import { defineConfig } from "prisma/config";

// The Prisma CLI does not read `.env` on its own. Node's built-in loader
// avoids a dotenv dependency; in CI and production the variables come from
// the real environment and no file exists.
if (existsSync(".env")) {
  loadEnvFile(".env");
}

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: {
    path: "prisma/migrations",
  },
  datasource: {
    // Optional here so `prisma generate` (which needs no database) works
    // without the variable, e.g. during `npm install` in CI.
    url: process.env["DATABASE_URL"],
  },
});
