import { describe, expect, it } from "vitest";

import { projectSchema, taskSchema, taskStatusSchema } from "./schemas";

const lead = "018f2b6c-7a10-7000-8000-000000000001";
const project = { name: "Website", description: "", status: "ACTIVE", startDate: "2026-12-01", dueDate: "", leadMemberId: lead };
const task = { title: "Write copy", description: "", priority: "HIGH", dueDate: "", assigneeMemberId: "" };

describe("projectSchema", () => {
  it("accepts a minimal project; empty description and due date become null", () => {
    expect(projectSchema.parse(project)).toEqual({ ...project, description: null, dueDate: null });
  });

  it("trims the name and refuses an empty or over-long one", () => {
    expect(projectSchema.parse({ ...project, name: "  Website  " }).name).toBe("Website");
    expect(projectSchema.safeParse({ ...project, name: "   " }).success).toBe(false);
    expect(projectSchema.safeParse({ ...project, name: "x".repeat(121) }).success).toBe(false);
  });

  it("refuses dates that are malformed or do not exist", () => {
    for (const startDate of ["", "01/12/2026", "2026-13-01", "2026-02-30", "2026-12-01T00:00:00Z"]) {
      expect(projectSchema.safeParse({ ...project, startDate }).success, startDate).toBe(false);
    }
    expect(projectSchema.safeParse({ ...project, dueDate: "2026-02-30" }).success).toBe(false);
  });

  it("refuses a due date before the start date, on the due date field", () => {
    const result = projectSchema.safeParse({ ...project, dueDate: "2026-11-30" });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path).toEqual(["dueDate"]);
    expect(projectSchema.safeParse({ ...project, dueDate: "2026-12-01" }).success).toBe(true);
  });

  it("refuses unknown statuses and a lead that is not an id", () => {
    expect(projectSchema.safeParse({ ...project, status: "ARCHIVED" }).success).toBe(false);
    expect(projectSchema.safeParse({ ...project, leadMemberId: "me" }).success).toBe(false);
    expect(projectSchema.safeParse({ ...project, leadMemberId: "" }).success).toBe(false);
  });
});

describe("taskSchema", () => {
  it("accepts a minimal task; an empty assignee means unassigned", () => {
    expect(taskSchema.parse(task)).toEqual({ ...task, description: null, dueDate: null, assigneeMemberId: null });
    expect(taskSchema.parse({ ...task, assigneeMemberId: lead }).assigneeMemberId).toBe(lead);
  });

  it("refuses an empty title, an unknown priority and an assignee that is not an id", () => {
    expect(taskSchema.safeParse({ ...task, title: " " }).success).toBe(false);
    expect(taskSchema.safeParse({ ...task, title: "x".repeat(201) }).success).toBe(false);
    expect(taskSchema.safeParse({ ...task, priority: "CRITICAL" }).success).toBe(false);
    expect(taskSchema.safeParse({ ...task, assigneeMemberId: "someone" }).success).toBe(false);
  });
});

describe("taskStatusSchema", () => {
  it("accepts the five statuses only", () => {
    for (const status of ["TODO", "IN_PROGRESS", "IN_REVIEW", "DONE", "CANCELLED"]) {
      expect(taskStatusSchema.safeParse(status).success).toBe(true);
    }
    expect(taskStatusSchema.safeParse("ARCHIVED").success).toBe(false);
  });
});
