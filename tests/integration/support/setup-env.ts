import { resolveTestDatabaseUrl } from "./test-database";

// Runs in every integration test worker before any test file is loaded.
// Redirects DATABASE_URL so that application code under test (`db()`) can
// only ever reach the test database.
process.env.DATABASE_URL = resolveTestDatabaseUrl();
// Lets `getServerEnv()` validate, so services that call `db()` can run.
process.env.AUTH_SECRET ??= "integration-test-secret-0123456789-abcdefghij";
