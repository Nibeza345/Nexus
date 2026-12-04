/**
 * What is safe and useful to write to the server log about an unexpected
 * error: enough to find the cause, and nothing a request carried.
 *
 * An error's *message* is deliberately left out. Database and validation
 * errors quote the values involved (an email address, a row, on occasion a
 * whole query's arguments), and an authentication request can contain a
 * password. What identifies a failure is its class, its code, the model and
 * fields a database error names, and where in the code it was thrown.
 */

export interface ErrorReport {
  /** The error's class: `PrismaClientKnownRequestError`, `TypeError`, ... */
  name: string;
  /** A Prisma error code (`P2002`), a PostgreSQL SQLSTATE or a Node code (`ECONNREFUSED`). */
  code?: string;
  /** The model a database error concerns. */
  model?: string;
  /** The fields or constraint a database error names. Names only, never values. */
  target?: string;
  /** The innermost stack frames: function and file position, without the message. */
  at?: string[];
  /** The same, for the error this one wraps. */
  cause?: ErrorReport;
}

const MAX_FRAMES = 6;
const SAFE_CODE = /^[A-Za-z0-9_.-]{1,40}$/;
const SAFE_NAME = /^[A-Za-z0-9_$.]{1,80}$/;
const SAFE_IDENTIFIER = /^[A-Za-z0-9_.]{1,80}$/;

const record = (value: unknown): Record<string, unknown> | null =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null;

function identifiers(value: unknown): string | undefined {
  const parts = (Array.isArray(value) ? value : [value]).filter((part): part is string => typeof part === "string" && SAFE_IDENTIFIER.test(part));
  return parts.length > 0 ? parts.slice(0, 8).join(",") : undefined;
}

/** Stack frames only: the lines that begin with "at", which never include the message. */
function frames(stack: unknown): string[] | undefined {
  if (typeof stack !== "string") return undefined;
  const lines = stack
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.startsWith("at "))
    .slice(0, MAX_FRAMES)
    .map((line) => line.slice(0, 300));
  return lines.length > 0 ? lines : undefined;
}

export function describeError(error: unknown, depth = 0): ErrorReport {
  const fields = record(error);
  if (fields === null) return { name: typeof error };

  const name = typeof fields.name === "string" && SAFE_NAME.test(fields.name) ? fields.name : "Error";
  const report: ErrorReport = { name };

  const code = fields.code;
  if ((typeof code === "string" && SAFE_CODE.test(code)) || typeof code === "number") report.code = String(code);

  const meta = record(fields.meta);
  if (meta) {
    const model = identifiers(meta.modelName);
    if (model) report.model = model;
    const target = identifiers(meta.target) ?? identifiers(meta.constraint) ?? identifiers(meta.field_name);
    if (target) report.target = target;
  }

  const at = frames(fields.stack);
  if (at) report.at = at;

  if (depth < 2 && fields.cause !== undefined && fields.cause !== null) report.cause = describeError(fields.cause, depth + 1);
  return report;
}

/** Writes one line to the server log for an unexpected failure. */
export function logServerError(scope: string, context: Record<string, string | number | boolean | undefined>, error: unknown): void {
  console.error(`[${scope}] unexpected error`, JSON.stringify({ ...context, error: describeError(error) }));
}
