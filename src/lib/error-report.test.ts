import { afterEach, describe, expect, it, vi } from "vitest";

import { describeError, logServerError } from "./error-report";

const SECRET = "hunter2-correct-horse";
const EMAIL = "nicole@example.test";

/** Shaped like a Prisma known-request error: a code, a meta block, and a message that quotes data. */
function databaseError() {
  const error = new Error(`Unique constraint failed on the fields: (\`email\`) value ${EMAIL} password ${SECRET}`);
  error.name = "PrismaClientKnownRequestError";
  Object.assign(error, { code: "P2002", meta: { modelName: "User", target: ["email"] }, clientVersion: "7.10.1" });
  return error;
}

describe("describeError", () => {
  it("reports the class, the code, the model and fields, and where it was thrown", () => {
    const report = describeError(databaseError());
    expect(report).toMatchObject({ name: "PrismaClientKnownRequestError", code: "P2002", model: "User", target: "email" });
    expect(report.at?.length).toBeGreaterThan(0);
    expect(report.at?.every((frame) => frame.startsWith("at "))).toBe(true);
    expect(report.at!.length).toBeLessThanOrEqual(6);
  });

  it("never includes the message, which is where values, addresses and secrets end up", () => {
    const serialized = JSON.stringify(describeError(databaseError()));
    expect(serialized).not.toContain(SECRET);
    expect(serialized).not.toContain(EMAIL);
    expect(serialized).not.toContain("Unique constraint");

    // A validation error quotes its whole argument object in the message.
    const validation = new Error(`Invalid invocation: { data: { password: "${SECRET}", token: "tok_${SECRET}" } }`);
    validation.name = "PrismaClientValidationError";
    expect(JSON.stringify(describeError(validation))).not.toContain(SECRET);
  });

  it("drops anything in the structured fields that is not a plain identifier", () => {
    const error = Object.assign(new Error("x"), {
      name: `Bad name with ${SECRET}`,
      code: `code with spaces ${SECRET}`,
      meta: { modelName: `User"; ${SECRET}`, target: [`email = '${EMAIL}'`, "organization_id"], cause: SECRET },
    });
    const report = describeError(error);
    expect(report.name).toBe("Error");
    expect(report.code).toBeUndefined();
    expect(report.model).toBeUndefined();
    expect(report.target).toBe("organization_id");
    expect(JSON.stringify(report)).not.toContain(SECRET);
    expect(JSON.stringify(report)).not.toContain(EMAIL);
  });

  it("follows the cause, a little way", () => {
    const refused = Object.assign(new Error(`connect ECONNREFUSED postgres://nexus:${SECRET}@db:5432`), { code: "ECONNREFUSED" });
    const outer = new Error("query failed", { cause: new Error("adapter failed", { cause: new Error("driver failed", { cause: refused }) }) });
    const report = describeError(outer);
    expect(report.cause?.cause?.name).toBe("Error");
    // Two levels down and no further.
    expect(report.cause?.cause?.cause).toBeUndefined();
    expect(describeError(new Error("outer", { cause: refused })).cause).toMatchObject({ name: "Error", code: "ECONNREFUSED" });
    expect(JSON.stringify(report)).not.toContain(SECRET);
  });

  it("copes with things that are not errors", () => {
    expect(describeError("a string with a secret")).toEqual({ name: "string" });
    expect(describeError(undefined)).toEqual({ name: "undefined" });
    expect(describeError(null)).toEqual({ name: "object" });
    expect(describeError({ code: 23505 })).toEqual({ name: "Error", code: "23505" });
  });
});

describe("logServerError", () => {
  afterEach(() => vi.restoreAllMocks());

  it("writes one line with the scope, the given context and the report, and no message", () => {
    const written: unknown[][] = [];
    vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => void written.push(args));

    logServerError("organizations", { operation: "createInvoice" }, databaseError());

    expect(written).toHaveLength(1);
    const [label, payload] = written[0] as [string, string];
    expect(label).toBe("[organizations] unexpected error");
    const parsed = JSON.parse(payload) as { operation: string; error: { name: string; code: string } };
    expect(parsed.operation).toBe("createInvoice");
    expect(parsed.error).toMatchObject({ name: "PrismaClientKnownRequestError", code: "P2002" });
    expect(payload).not.toContain(SECRET);
    expect(payload).not.toContain(EMAIL);
  });
});
