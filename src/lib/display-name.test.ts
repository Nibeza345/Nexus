import { describe, expect, it } from "vitest";

import { profileSchema } from "@/features/auth/schemas";

import { DISPLAY_NAME_MAX, normalizeDisplayName } from "./display-name";

describe("normalizeDisplayName", () => {
  it("trims and collapses whitespace", () => {
    expect(normalizeDisplayName("  Nicole   Nibeza ")).toBe("Nicole Nibeza");
    expect(normalizeDisplayName("N")).toBe("N");
    expect(normalizeDisplayName("Zoë Ångström-Ōta 李")).toBe("Zoë Ångström-Ōta 李");
  });

  it("refuses an empty name, one that is too long, and anything that is not text", () => {
    for (const value of ["", "   ", "x".repeat(DISPLAY_NAME_MAX + 1), null, undefined, 42, {}, ["Nicole"], true]) {
      expect(normalizeDisplayName(value), JSON.stringify(value)).toBeNull();
    }
    expect(normalizeDisplayName("x".repeat(DISPLAY_NAME_MAX))).toHaveLength(DISPLAY_NAME_MAX);
    // The limit is on the name as stored, after tidying.
    expect(normalizeDisplayName(`  ${"x".repeat(DISPLAY_NAME_MAX)}  `)).toHaveLength(DISPLAY_NAME_MAX);
  });

  it("refuses control characters: a name is one line", () => {
    for (const value of ["Nicole\nNibeza", "Nicole\tNibeza", "Nic\u0000ole", "Nicole\r", "\u007fNicole", "A\u001bB"]) {
      expect(normalizeDisplayName(value), JSON.stringify(value)).toBeNull();
    }
  });

  it("keeps text that only looks dangerous: it is stored as text and shown as text", () => {
    expect(normalizeDisplayName("<script>alert(1)</script>")).toBe("<script>alert(1)</script>");
    expect(normalizeDisplayName("Robert'); DROP TABLE users;--")).toBe("Robert'); DROP TABLE users;--");
  });
});

describe("profileSchema", () => {
  const issue = (name: unknown) => {
    const result = profileSchema.safeParse({ name });
    return result.success ? null : result.error.issues[0]?.message;
  };

  it("accepts a name and returns it tidied", () => {
    expect(profileSchema.parse({ name: "  Nicole   Nibeza " })).toEqual({ name: "Nicole Nibeza" });
  });

  it("explains what is wrong", () => {
    expect(issue("")).toBe("Enter your name.");
    expect(issue("   ")).toBe("Enter your name.");
    expect(issue("x".repeat(101))).toBe("Use at most 100 characters, on one line.");
    expect(issue("two\nlines")).toBe("Use at most 100 characters, on one line.");
    expect(issue(undefined)).toBe("Enter your name.");
  });

  it("has a name and nothing else: no email, image, role or id can ride along", () => {
    const parsed = profileSchema.parse({ name: "Nicole", email: "attacker@example.test", image: "https://evil.test/x.png", emailVerified: true, id: "someone-else" });
    expect(parsed).toEqual({ name: "Nicole" });
  });
});
