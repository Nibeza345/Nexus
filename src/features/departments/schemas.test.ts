import { describe, expect, it } from "vitest";

import { departmentNameKey, normalizeDepartmentName, normalizeJobTitle } from "@/server/departments/names";

import { departmentSchema, employeeProfileSchema } from "./schemas";

const id = "018f2b6c-7a10-7000-8000-000000000001";

describe("department names", () => {
  it("are trimmed and have inner whitespace collapsed, keeping their case", () => {
    expect(normalizeDepartmentName("  Customer   Success ")).toBe("Customer Success");
    expect(normalizeDepartmentName("R&D\t Lab\nEast")).toBe("R&D Lab East");
    expect(normalizeDepartmentName("Finance")).toBe("Finance");
  });

  it("are refused when empty, too long, not text, or containing control characters", () => {
    for (const value of ["", "   ", "\t\n", "x".repeat(81), "Nul\u0000", "Bell\u0007", 42, null, undefined, {}]) {
      expect(normalizeDepartmentName(value), JSON.stringify(value)).toBeNull();
    }
    expect(normalizeDepartmentName("x".repeat(80))).toHaveLength(80);
  });

  it("are the same department when they differ only by case", () => {
    expect(departmentNameKey("Finance")).toBe(departmentNameKey("FINANCE"));
    expect(departmentNameKey(normalizeDepartmentName("  fInAnCe ")!)).toBe("finance");
    expect(departmentNameKey("Finance")).not.toBe(departmentNameKey("Finances"));
  });
});

describe("job titles", () => {
  it("are tidied; blank means none; over-long or malformed is invalid", () => {
    expect(normalizeJobTitle("  Senior   Engineer ")).toBe("Senior Engineer");
    expect(normalizeJobTitle("")).toBeNull();
    expect(normalizeJobTitle("   ")).toBeNull();
    expect(normalizeJobTitle(null)).toBeNull();
    expect(normalizeJobTitle("x".repeat(120))).toHaveLength(120);
    expect(normalizeJobTitle("x".repeat(121))).toBeUndefined();
    expect(normalizeJobTitle("Nul\u0000")).toBeUndefined();
    expect(normalizeJobTitle(7)).toBeUndefined();
  });
});

describe("departmentSchema", () => {
  it("accepts a department; empty description and manager become null", () => {
    expect(departmentSchema.parse({ name: " People  Ops ", description: "", managerMemberId: "" })).toEqual({
      name: "People Ops",
      description: null,
      managerMemberId: null,
    });
    expect(departmentSchema.parse({ name: "Legal", description: " Contracts ", managerMemberId: id })).toEqual({
      name: "Legal",
      description: "Contracts",
      managerMemberId: id,
    });
  });

  it("reports problems on the right field", () => {
    const field = (input: Record<string, string>) => departmentSchema.safeParse(input).error?.issues[0]?.path[0];
    expect(field({ name: "  ", description: "", managerMemberId: "" })).toBe("name");
    expect(field({ name: "x".repeat(81), description: "", managerMemberId: "" })).toBe("name");
    expect(field({ name: "Ok", description: "x".repeat(2001), managerMemberId: "" })).toBe("description");
    expect(field({ name: "Ok", description: "", managerMemberId: "me" })).toBe("managerMemberId");
  });
});

describe("employeeProfileSchema", () => {
  it("accepts a title and a department, either of which may be empty", () => {
    expect(employeeProfileSchema.parse({ jobTitle: "", departmentId: "" })).toEqual({ jobTitle: null, departmentId: null });
    expect(employeeProfileSchema.parse({ jobTitle: " Analyst ", departmentId: id })).toEqual({ jobTitle: "Analyst", departmentId: id });
  });

  it("has no role or status field: extra keys are dropped, not applied", () => {
    const parsed = employeeProfileSchema.parse({ jobTitle: "Analyst", departmentId: "", role: "OWNER", status: "ACTIVE" });
    expect(Object.keys(parsed).sort()).toEqual(["departmentId", "jobTitle"]);
  });

  it("refuses an over-long title and a department that is not an id", () => {
    expect(employeeProfileSchema.safeParse({ jobTitle: "x".repeat(121), departmentId: "" }).success).toBe(false);
    expect(employeeProfileSchema.safeParse({ jobTitle: "", departmentId: "finance" }).success).toBe(false);
  });
});