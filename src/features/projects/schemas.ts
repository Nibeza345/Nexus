import { z } from "zod";

import { PROJECT_STATUSES, TASK_PRIORITIES, TASK_STATUSES } from "@/server/rbac/projects";

/** Validation for project and task forms. Messages are shown next to the field. */

const isRealDate = (value: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
};

export const date = z.string("Choose a date.").trim().refine(isRealDate, "Enter a valid date.");
/** An empty field means "no date". */
export const optionalDate = z
  .string()
  .trim()
  .transform((value) => (value === "" ? null : value))
  .refine((value) => value === null || isRealDate(value), "Enter a valid date.");

const description = z
  .string()
  .trim()
  .max(4000, "Use at most 4000 characters.")
  .transform((value) => (value === "" ? null : value));

export const idSchema = z.uuid();

export const projectSchema = z
  .object({
    name: z.string("Enter a name.").trim().min(1, "Enter a name.").max(120, "Use at most 120 characters."),
    description,
    status: z.enum(PROJECT_STATUSES, "Choose a status."),
    startDate: date,
    dueDate: optionalDate,
    leadMemberId: z.uuid("Choose a project lead."),
  })
  .refine((value) => value.dueDate === null || value.dueDate >= value.startDate, {
    path: ["dueDate"],
    message: "The due date cannot be before the start date.",
  });

export const taskSchema = z.object({
  title: z.string("Enter a title.").trim().min(1, "Enter a title.").max(200, "Use at most 200 characters."),
  description,
  priority: z.enum(TASK_PRIORITIES, "Choose a priority."),
  dueDate: optionalDate,
  /** An empty value means "unassigned". */
  assigneeMemberId: z
    .string()
    .trim()
    .transform((value) => (value === "" ? null : value))
    .refine((value) => value === null || idSchema.safeParse(value).success, "Choose someone on the project."),
});

export const taskStatusSchema = z.enum(TASK_STATUSES, "Choose a status.");
