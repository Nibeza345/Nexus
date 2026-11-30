/**
 * Department names. Pure, shared by the form schema and the service.
 *
 * A name is stored as typed, with surrounding whitespace removed and runs of
 * whitespace collapsed to one space. Two names are the same department when
 * they are equal ignoring case; the database holds that with a unique index
 * on (organization_id, lower(name)).
 */
export const DEPARTMENT_NAME_MAX = 80;
export const DEPARTMENT_DESCRIPTION_MAX = 2000;
export const JOB_TITLE_MAX = 120;

// Control characters have no place in a name, and PostgreSQL cannot store NUL.
const CONTROL = /[\u0000-\u001f\u007f]/;

/** The stored form of a name, or null when it cannot be one. */
export function normalizeDepartmentName(value: unknown): string | null {
  if (typeof value !== "string" || CONTROL.test(value.replace(/[\t\n\r]/g, " "))) return null;
  const name = value.replace(/\s+/g, " ").trim();
  return name.length === 0 || name.length > DEPARTMENT_NAME_MAX ? null : name;
}

/** What uniqueness is judged on. */
export const departmentNameKey = (name: string): string => name.toLowerCase();

/** The stored form of a job title: null for "none", or undefined when invalid. */
export function normalizeJobTitle(value: unknown): string | null | undefined {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string" || CONTROL.test(value.replace(/[\t\n\r]/g, " "))) return undefined;
  const title = value.replace(/\s+/g, " ").trim();
  if (title.length === 0) return null;
  return title.length > JOB_TITLE_MAX ? undefined : title;
}
