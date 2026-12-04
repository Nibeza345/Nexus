import { describe, expect, it } from "vitest";

import { referenceOf } from "./error-reference";

describe("referenceOf", () => {
  it("returns the digest of a server error", () => {
    expect(referenceOf(Object.assign(new Error("An error occurred in the Server Components render."), { digest: "2847461920" }))).toBe("2847461920");
    expect(referenceOf({ digest: "abc_DEF-123" })).toBe("abc_DEF-123");
  });

  it("returns nothing for an error without one, or for something that is not an error", () => {
    for (const value of [new Error("client error"), {}, null, undefined, "digest", 42, { digest: 42 }, { digest: null }]) {
      expect(referenceOf(value), JSON.stringify(value)).toBeNull();
    }
  });

  it("never passes on a digest that is not a short opaque token: it is shown on the page", () => {
    for (const digest of ["", "x".repeat(65), "NEXT_REDIRECT;replace;/sign-in;307;", "<img src=x>", "relation \"users\" does not exist", "two words", "a\nb"]) {
      expect(referenceOf({ digest }), JSON.stringify(digest)).toBeNull();
    }
    expect(referenceOf({ digest: "x".repeat(64) })).toHaveLength(64);
  });
});