/**
 * Choices offered in organization settings. The database accepts any
 * three-letter currency code; this list is what the UI offers and what the
 * validation schema allows.
 */
export const CURRENCIES = [
  ["USD", "US dollar"],
  ["EUR", "Euro"],
  ["GBP", "Pound sterling"],
  ["RWF", "Rwandan franc"],
  ["KES", "Kenyan shilling"],
  ["UGX", "Ugandan shilling"],
  ["TZS", "Tanzanian shilling"],
  ["NGN", "Nigerian naira"],
  ["GHS", "Ghanaian cedi"],
  ["ZAR", "South African rand"],
  ["CAD", "Canadian dollar"],
  ["AUD", "Australian dollar"],
  ["CHF", "Swiss franc"],
  ["JPY", "Japanese yen"],
  ["CNY", "Chinese yuan"],
  ["INR", "Indian rupee"],
  ["AED", "UAE dirham"],
  ["BRL", "Brazilian real"],
] as const;

export const CURRENCY_CODES = CURRENCIES.map(([code]) => code) as readonly string[];

/** IANA time zones known to this runtime, plus UTC. */
export function timeZones(): string[] {
  return ["UTC", ...Intl.supportedValuesOf("timeZone").filter((zone) => zone !== "UTC")];
}

export function isTimeZone(value: string): boolean {
  if (value === "UTC") return true;
  try {
    // Throws a RangeError for anything that is not a valid zone.
    new Intl.DateTimeFormat("en", { timeZone: value });
    return Intl.supportedValuesOf("timeZone").includes(value);
  } catch {
    return false;
  }
}
