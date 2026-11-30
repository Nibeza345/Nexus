import { describe, expect, it } from "vitest";

import { getSqlState, getViolatedCheckConstraint } from "./errors";

/** Shape recorded from Prisma 7.10 + @prisma/adapter-pg (see integration tests). */
const prismaError = (originalCode: unknown, originalMessage = "boom") => ({
  name: "PrismaClientKnownRequestError",
  code: "P2039",
  meta: {
    modelName: "Organization",
    driverAdapterError: {
      name: "DriverAdapterError",
      cause: { kind: "postgres", originalCode, originalMessage },
    },
  },
});

describe("getSqlState", () => {
  it("returns the original SQLSTATE of a driver error", () => {
    expect(getSqlState(prismaError("NX001"))).toBe("NX001");
    expect(getSqlState(prismaError("23514"))).toBe("23514");
  });

  it.each([
    ["null", null],
    ["undefined", undefined],
    ["a string", "NX001"],
    ["a plain Error", new Error("NX001")],
    ["an error without meta", { code: "P2002" }],
    ["meta without a driver error", { code: "P2002", meta: { target: ["slug"] } }],
    ["a driver error without a cause", { meta: { driverAdapterError: {} } }],
    ["a non-string code", prismaError(23514)],
  ])("returns undefined for %s", (_label, value) => {
    expect(getSqlState(value)).toBeUndefined();
  });
});

describe("getViolatedCheckConstraint", () => {
  it("extracts the constraint name from a CHECK violation", () => {
    const error = prismaError(
      "23514",
      'new row for relation "organizations" violates check constraint "organizations_slug_format_check"',
    );
    expect(getViolatedCheckConstraint(error)).toBe("organizations_slug_format_check");
  });

  it("returns undefined for other SQLSTATEs, even if the message looks similar", () => {
    const error = prismaError("NX001", 'violates check constraint "x"');
    expect(getViolatedCheckConstraint(error)).toBeUndefined();
  });

  it("returns undefined when the message has no constraint name", () => {
    expect(getViolatedCheckConstraint(prismaError("23514", "something else"))).toBeUndefined();
  });
});
