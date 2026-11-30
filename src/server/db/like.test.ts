import { describe, expect, it } from "vitest";

import { searchTerm } from "./like";

describe("searchTerm", () => {
  it("passes ordinary text through, trimmed", () => {
    expect(searchTerm("  Amina Keza ")).toBe("Amina Keza");
    expect(searchTerm("o'brien@example.test")).toBe("o'brien@example.test");
  });

  it("escapes the LIKE wildcards and the escape character", () => {
    expect(searchTerm("%")).toBe("\\%");
    expect(searchTerm("_")).toBe("\\_");
    expect(searchTerm("100%_done")).toBe("100\\%\\_done");
    expect(searchTerm("a\\b")).toBe("a\\\\b");
    expect(searchTerm("\\%")).toBe("\\\\\\%");
  });

  it("returns undefined for nothing to search for", () => {
    for (const value of ["", "   ", undefined, null, 42, {}, []]) expect(searchTerm(value)).toBeUndefined();
  });

  it("bounds the length before escaping", () => {
    expect(searchTerm("x".repeat(500))).toHaveLength(100);
    expect(searchTerm("%".repeat(500))).toBe("\\%".repeat(100));
    expect(searchTerm("abcdef", 3)).toBe("abc");
  });
});