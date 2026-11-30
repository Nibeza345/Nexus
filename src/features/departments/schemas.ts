import { z } from "zod";

import {
  DEPARTMENT_DESCRIPTION_MAX,
  DEPARTMENT_NAME_MAX,
  JOB_TITLE_MAX,
  normalizeDepartmentName,
  normalizeJobTitle,
} from "@/server/departments/names";

/** Validation for department and work-profile forms. Messages are shown next to the field. */

/** An empty select value means "none"; anything else must be an id. */
const optionalId = (message: string) =>
  z
    .string()
    .trim()
    .transform((value) => (value === "" ? null : value))
    .refine((value) => value === null || z.uuid().safeParse(value).success, message);

export const departmentSchema = z.object({
  name: z
    .string("Enter a name.")
    .transform((value, context) => {
      const name = normalizeDepartmentName(value);
      if (name === null) {
        context.addIssue({
          code: "custom",
          message: value.trim() === "" ? "Enter a name." : `Use at most ${DEPARTMENT_NAME_MAX} characters, without control characters.`,
        });
        return z.NEVER;
      }
      return name;
    }),
  description: z
    .string()
    .trim()
    .max(DEPARTMENT_DESCRIPTION_MAX, `Use at most ${DEPARTMENT_DESCRIPTION_MAX} characters.`)
    .transform((value) => (value === "" ? null : value)),
  managerMemberId: optionalId("Choose someone from the list."),
});

export const employeeProfileSchema = z.object({
  jobTitle: z.string().transform((value, context) => {
    const title = normalizeJobTitle(value);
    if (title === undefined) {
      context.addIssue({ code: "custom", message: `Use at most ${JOB_TITLE_MAX} characters, without control characters.` });
      return z.NEVER;
    }
    return title;
  }),
  departmentId: optionalId("Choose a department from the list."),
});