/**
 * Reads the PostgreSQL SQLSTATE out of an error thrown by Prisma.
 *
 * With the `pg` driver adapter, a database error Prisma has no dedicated code
 * for (CHECK violations, errors raised by triggers) arrives as P2039 with the
 * driver's error nested in `meta`. This is the only supported way for the
 * data-access layer to tell such errors apart; never match on message text.
 *
 * Returns `undefined` for anything that is not a database error, and for the
 * errors Prisma maps itself (use `error.code`: P2002 unique, P2003 foreign
 * key, P2025 not found).
 *
 * Security: the driver error's `detail` can contain the full failing row.
 * Never forward a database error, or any part of it, to a client.
 */
export function getSqlState(error: unknown): string | undefined {
  if (!isRecord(error) || !isRecord(error.meta)) return undefined;
  const adapterError = error.meta.driverAdapterError;
  if (!isRecord(adapterError) || !isRecord(adapterError.cause)) return undefined;
  const code = adapterError.cause.originalCode;
  return typeof code === "string" ? code : undefined;
}

/** Name of the violated constraint for a CHECK violation, when reported. */
export function getViolatedCheckConstraint(error: unknown): string | undefined {
  if (getSqlState(error) !== "23514") return undefined;
  if (!isRecord(error) || !isRecord(error.meta)) return undefined;
  const adapterError = error.meta.driverAdapterError;
  if (!isRecord(adapterError) || !isRecord(adapterError.cause)) return undefined;
  const message = adapterError.cause.originalMessage;
  if (typeof message !== "string") return undefined;
  return /violates check constraint "([^"]+)"/.exec(message)?.[1];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
