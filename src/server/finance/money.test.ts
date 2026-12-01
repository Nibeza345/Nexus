import { describe, expect, it } from "vitest";

import { CURRENCY_CODES } from "@/features/organizations/options";

import {
  calculateInvoice,
  CURRENCY_EXPONENTS,
  displayMoney,
  exponentOf,
  formatAmount,
  formatInvoiceNumber,
  formatQuantity,
  formatRate,
  fromStored,
  isSupportedCurrency,
  lineTotal,
  maxAmountMinor,
  parseAmount,
  parseQuantity,
  parseRate,
  quantityFromStored,
  rateFromStored,
  taxOn,
} from "./money";

const q = (value: string) => parseQuantity(value)!;
const usd = (value: string) => parseAmount(value, "USD")!;

describe("currencies", () => {
  it("every currency an organization can choose has a defined precision, and nothing else does", () => {
    expect(Object.keys(CURRENCY_EXPONENTS).sort()).toEqual([...CURRENCY_CODES].sort());
    expect(Object.entries(CURRENCY_EXPONENTS).filter(([, exponent]) => exponent === 0).map(([code]) => code).sort()).toEqual(["JPY", "RWF", "UGX"]);
  });

  it("recognises supported ISO 4217 codes only, exactly as written", () => {
    for (const code of ["USD", "RWF", "JPY", "EUR"]) expect(isSupportedCurrency(code)).toBe(true);
    for (const code of ["usd", "US", "USDD", "BHD", "KWD", "XXX", "", " USD", "constructor", "__proto__", "toString", null, undefined, 840]) {
      expect(isSupportedCurrency(code), String(code)).toBe(false);
    }
    expect(() => exponentOf("BHD")).toThrow(RangeError);
    expect(() => exponentOf("constructor")).toThrow(RangeError);
  });
});

describe("parseAmount", () => {
  it("reads plain decimals into minor units", () => {
    expect(parseAmount("0", "USD")).toBe(0n);
    expect(parseAmount("1", "USD")).toBe(100n);
    expect(parseAmount("1.5", "USD")).toBe(150n);
    expect(parseAmount("1234.56", "USD")).toBe(123456n);
    expect(parseAmount(" 19.99 ", "EUR")).toBe(1999n);
    expect(parseAmount("0.01", "USD")).toBe(1n);
    expect(parseAmount("1500", "RWF")).toBe(1500n);
    expect(parseAmount("1500", "JPY")).toBe(1500n);
  });

  it("refuses more decimals than the currency has, instead of rounding", () => {
    expect(parseAmount("10.005", "USD")).toBeNull();
    expect(parseAmount("10.999", "USD")).toBeNull();
    expect(parseAmount("10.5", "JPY")).toBeNull();
    expect(parseAmount("10.0", "RWF")).toBeNull();
    expect(parseAmount("10.", "USD")).toBeNull();
  });

  it("refuses everything that is not a plain non-negative decimal", () => {
    const bad = ["", " ", "-1", "+1", "1e3", "1E3", "0x10", "1,000", "1 000", "1.2.3", ".5", "abc", "12abc", "NaN", "Infinity", "١٢", "1_000", "$5", "5 USD", "--5", "1/2"];
    for (const input of bad) expect(parseAmount(input, "USD"), JSON.stringify(input)).toBeNull();
    for (const input of [5, 5.5, null, undefined, {}, [], true, 5n]) expect(parseAmount(input, "USD"), String(input)).toBeNull();
  });

  it("accepts up to the maximum and nothing above it", () => {
    expect(parseAmount("9999999999.99", "USD")).toBe(999999999999n);
    expect(parseAmount("9999999999", "JPY")).toBe(9999999999n);
    expect(parseAmount("10000000000", "USD")).toBeNull();
    expect(parseAmount("99999999999", "JPY")).toBeNull();
    expect(maxAmountMinor("USD")).toBe(999999999999n);
    expect(maxAmountMinor("JPY")).toBe(9999999999n);
  });

  it("is exact where floating point is not", () => {
    // 0.1 + 0.2 !== 0.3 in binary floating point.
    expect(usd("0.1") + usd("0.2")).toBe(usd("0.3"));
    expect(usd("0.07") * 100n).toBe(usd("7"));
    // 1.15 * 100 is 114.99999999999999 as a double.
    expect(usd("1.15")).toBe(115n);
    expect(usd("4.35")).toBe(435n);
    let sum = 0n;
    for (let index = 0; index < 1000; index++) sum += usd("0.01");
    expect(sum).toBe(usd("10"));
  });
});

describe("formatting and storage", () => {
  it("formatAmount and parseAmount are inverses", () => {
    for (const [currency, samples] of Object.entries({ USD: ["0.00", "0.01", "1.50", "1234.56", "9999999999.99"], JPY: ["0", "1", "1500", "9999999999"] })) {
      for (const sample of samples) expect(formatAmount(parseAmount(sample, currency)!, currency)).toBe(sample);
    }
    expect(formatAmount(5n, "USD")).toBe("0.05");
    expect(formatAmount(-150n, "USD")).toBe("-1.50");
  });

  it("reads stored NUMERIC(16,2) values exactly", () => {
    expect(fromStored("1234.50", "USD")).toBe(123450n);
    expect(fromStored("0.00", "USD")).toBe(0n);
    expect(fromStored("7", "USD")).toBe(700n);
    expect(fromStored("7.5", "USD")).toBe(750n);
    expect(fromStored("1500.00", "RWF")).toBe(1500n);
    expect(fromStored({ toString: () => "99.99" }, "EUR")).toBe(9999n);
    expect(fromStored("-3.25", "USD")).toBe(-325n);
  });

  it("refuses stored values that could not have been written by this application", () => {
    expect(() => fromStored("1500.50", "RWF")).toThrow(RangeError);
    expect(() => fromStored("1.234", "USD")).toThrow(RangeError);
    expect(() => fromStored("1e3", "USD")).toThrow(RangeError);
    expect(() => fromStored("abc", "USD")).toThrow(RangeError);
  });

  it("always shows the currency code, grouped, with the currency's own decimals", () => {
    expect(displayMoney(123456n, "USD")).toBe("USD 1,234.56");
    expect(displayMoney(5n, "USD")).toBe("USD 0.05");
    expect(displayMoney(0n, "EUR")).toBe("EUR 0.00");
    expect(displayMoney(1234567n, "RWF")).toBe("RWF 1,234,567");
    expect(displayMoney(999999999999n, "USD")).toBe("USD 9,999,999,999.99");
    expect(displayMoney(-250n, "USD")).toBe("USD -2.50");
    for (const currency of Object.keys(CURRENCY_EXPONENTS)) expect(displayMoney(100n, currency).startsWith(`${currency} `)).toBe(true);
  });
});

describe("quantities and rates", () => {
  it("quantities have up to three decimals and are greater than zero", () => {
    expect(parseQuantity("1")).toBe(1000n);
    expect(parseQuantity("1.5")).toBe(1500n);
    expect(parseQuantity("0.125")).toBe(125n);
    expect(parseQuantity("999999999")).toBe(999999999000n);
    for (const bad of ["0", "0.000", "-1", "1.2345", "1e2", "", "abc", "1,5", "1000000000"]) expect(parseQuantity(bad), bad).toBeNull();
    expect(parseQuantity(2)).toBeNull();
    expect(formatQuantity(1500n)).toBe("1.5");
    expect(formatQuantity(2000n)).toBe("2");
    expect(formatQuantity(125n)).toBe("0.125");
    expect(quantityFromStored("1.500")).toBe(1500n);
    expect(quantityFromStored("12")).toBe(12000n);
  });

  it("rates are percentages from 0 to 100 with up to three decimals", () => {
    expect(parseRate("0")).toBe(0n);
    expect(parseRate("18")).toBe(18000n);
    expect(parseRate("7.5")).toBe(7500n);
    expect(parseRate("8.875")).toBe(8875n);
    expect(parseRate("100")).toBe(100000n);
    for (const bad of ["100.001", "101", "-1", "18%", "1.2345", "", "abc", "1e1"]) expect(parseRate(bad), bad).toBeNull();
    expect(formatRate(18000n)).toBe("18");
    expect(formatRate(8875n)).toBe("8.875");
    expect(rateFromStored("18.000")).toBe(18000n);
    expect(() => rateFromStored("250")).toThrow(RangeError);
  });
});

describe("line totals", () => {
  it("multiply exactly when the result is a whole number of minor units", () => {
    expect(lineTotal(q("2"), usd("19.99"))).toBe(usd("39.98"));
    expect(lineTotal(q("1.5"), usd("100"))).toBe(usd("150"));
    expect(lineTotal(q("3"), usd("0.10"))).toBe(usd("0.30"));
    expect(lineTotal(q("1"), 0n)).toBe(0n);
    expect(lineTotal(q("12"), parseAmount("1500", "RWF")!)).toBe(18000n);
  });

  it("round half up when the product falls between minor units", () => {
    // 0.333 x 1.00 = 0.333 -> 0.33
    expect(lineTotal(q("0.333"), usd("1"))).toBe(33n);
    // 0.335 x 1.00 = 0.335 -> 0.34 (half goes up)
    expect(lineTotal(q("0.335"), usd("1"))).toBe(34n);
    // 0.334 x 1.00 = 0.334 -> 0.33
    expect(lineTotal(q("0.334"), usd("1"))).toBe(33n);
    // 1.005 x 1.00 = 1.005 -> 1.01, which floating point gets wrong (1.00)
    expect(lineTotal(q("1.005"), usd("1"))).toBe(101n);
    // 2.675 x 1.00 -> 2.68, another classic floating-point miss (2.67)
    expect(lineTotal(q("2.675"), usd("1"))).toBe(268n);
    // Whole yen: 0.5 x 3 = 1.5 -> 2
    expect(lineTotal(q("0.5"), 3n)).toBe(2n);
  });

  it("stay exact at the top of the range", () => {
    expect(lineTotal(q("999999999"), usd("9999999999.99"))).toBe(999999999n * 999999999999n);
  });
});

describe("tax", () => {
  it("applies a rate to the taxable amount, rounding half up once", () => {
    expect(taxOn(usd("100"), parseRate("18")!)).toBe(usd("18"));
    expect(taxOn(usd("19.99"), parseRate("7.5")!)).toBe(150n); // 1.49925 -> 1.50
    expect(taxOn(usd("0.01"), parseRate("50")!)).toBe(1n); // 0.005 -> 0.01
    expect(taxOn(usd("0.01"), parseRate("49.999")!)).toBe(0n);
    expect(taxOn(usd("123.45"), 0n)).toBe(0n);
    expect(taxOn(usd("123.45"), parseRate("100")!)).toBe(usd("123.45"));
    expect(taxOn(1001n, parseRate("18")!)).toBe(180n); // whole francs: 180.18 -> 180
  });
});

describe("calculateInvoice", () => {
  const lines = [
    { quantityThousandths: q("2"), unitPriceMinor: usd("19.99") },
    { quantityThousandths: q("1.5"), unitPriceMinor: usd("100") },
    { quantityThousandths: q("3"), unitPriceMinor: usd("0.10") },
  ];
  const calculate = (discount: string, rate: string | null, items = lines) =>
    calculateInvoice(items, usd(discount), rate === null ? null : parseRate(rate), "USD");

  it("computes every figure from quantities, prices, a discount and a rate", () => {
    const result = calculate("10.28", "18");
    expect(result).toEqual({
      ok: true,
      totals: {
        lineTotals: [usd("39.98"), usd("150"), usd("0.30")],
        subtotal: usd("190.28"),
        discount: usd("10.28"),
        taxable: usd("180"),
        tax: usd("32.40"),
        total: usd("212.40"),
      },
    });
  });

  it("without a tax rate there is no tax; with a zero rate there is a tax of zero", () => {
    expect(calculate("0", null)).toMatchObject({ ok: true, totals: { subtotal: usd("190.28"), tax: 0n, total: usd("190.28") } });
    expect(calculate("0", "0")).toMatchObject({ ok: true, totals: { tax: 0n, total: usd("190.28") } });
  });

  it("the lines always add up to the subtotal, and the parts to the total", () => {
    const awkward = Array.from({ length: 37 }, (_, index) => ({
      quantityThousandths: q(`${index + 1}.${String((index * 37) % 1000).padStart(3, "0")}`),
      unitPriceMinor: usd(`${(index * 13) % 97}.${String((index * 7) % 100).padStart(2, "0")}`),
    }));
    const result = calculateInvoice(awkward, usd("3.33"), parseRate("8.875"), "USD");
    if (!result.ok) throw new Error(result.problem);
    const { lineTotals, subtotal, discount, taxable, tax, total } = result.totals;
    expect(lineTotals.reduce((sum, amount) => sum + amount, 0n)).toBe(subtotal);
    expect(taxable).toBe(subtotal - discount);
    expect(total).toBe(subtotal - discount + tax);
    expect(tax).toBe(taxOn(taxable, parseRate("8.875")!));
  });

  it("a discount may equal the subtotal (a free invoice) but not exceed it", () => {
    expect(calculate("190.28", "18")).toMatchObject({ ok: true, totals: { taxable: 0n, tax: 0n, total: 0n } });
    expect(calculate("190.29", null)).toEqual({ ok: false, problem: "discount_exceeds_subtotal" });
  });

  it("needs at least one line, and refuses amounts beyond the maximum", () => {
    expect(calculate("0", null, [])).toEqual({ ok: false, problem: "no_items" });
    const huge = [{ quantityThousandths: q("999999999"), unitPriceMinor: usd("9999999999.99") }];
    expect(calculate("0", null, huge)).toEqual({ ok: false, problem: "amount_too_large" });
    const many = Array.from({ length: 3 }, () => ({ quantityThousandths: q("1"), unitPriceMinor: usd("9999999999.99") }));
    expect(calculate("0", null, many)).toEqual({ ok: false, problem: "amount_too_large" });
    const taxed = [{ quantityThousandths: q("1"), unitPriceMinor: usd("9999999999.99") }];
    expect(calculate("0", "1", taxed)).toEqual({ ok: false, problem: "amount_too_large" });
  });

  it("never produces a negative figure", () => {
    for (const discount of ["0", "0.01", "100", "190.28"]) {
      const result = calculate(discount, "18");
      if (!result.ok) throw new Error(result.problem);
      for (const amount of [...result.totals.lineTotals, result.totals.subtotal, result.totals.taxable, result.totals.tax, result.totals.total]) {
        expect(amount >= 0n).toBe(true);
      }
    }
  });

  it("works in whole-unit currencies without inventing decimals", () => {
    const result = calculateInvoice([{ quantityThousandths: q("2.5"), unitPriceMinor: 1001n }], 2n, parseRate("18"), "RWF");
    // 2.5 x 1001 = 2502.5 -> 2503; taxable 2501; tax 450.18 -> 450
    expect(result).toMatchObject({ ok: true, totals: { subtotal: 2503n, taxable: 2501n, tax: 450n, total: 2951n } });
  });
});

describe("invoice numbers", () => {
  it("are INV, the issue year and a six-digit sequence", () => {
    expect(formatInvoiceNumber(1, "2026-12-01")).toBe("INV-2026-000001");
    expect(formatInvoiceNumber(42, "2027-01-15")).toBe("INV-2027-000042");
    expect(formatInvoiceNumber(999999, "2026-06-30")).toBe("INV-2026-999999");
    // Outgrowing six digits keeps working, and stays unique.
    expect(formatInvoiceNumber(1000000, "2026-06-30")).toBe("INV-2026-1000000");
  });

  it("refuse a sequence or date that is not valid", () => {
    for (const sequence of [0, -1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1]) expect(() => formatInvoiceNumber(sequence, "2026-01-01")).toThrow(RangeError);
    for (const date of ["2026", "01/12/2026", "", "2026-1-1"]) expect(() => formatInvoiceNumber(1, date)).toThrow(RangeError);
  });
});
