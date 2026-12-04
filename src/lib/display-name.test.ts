import { describe, expect, it } from "vitest";

import { profileSchema, signUpSchema } from "@/features/auth/schemas";

import { checkDisplayName, DISPLAY_NAME_MAX, normalizeDisplayName } from "./display-name";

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

  it("refuses characters that change the direction of the text around the name", () => {
    // U+061C, U+200E, U+200F, U+202A to U+202E, U+2066 to U+2069: each one, anywhere in the name.
    const controls = ["\u061c", "\u200e", "\u200f", "\u202a", "\u202b", "\u202c", "\u202d", "\u202e", "\u2066", "\u2067", "\u2068", "\u2069"];
    for (const control of controls) {
      const code = control.codePointAt(0)!.toString(16);
      for (const value of [`${control}Nicole`, `Nic${control}ole`, `Nicole${control}`]) {
        expect(checkDisplayName(value), `U+${code}`).toEqual({ ok: false, problem: "direction" });
      }
    }
    // The classic: a name that makes what follows it read backwards.
    expect(normalizeDisplayName("Nicole\u202e nimdA")).toBeNull();
    // The characters on either side of each range are not affected.
    for (const neighbour of ["\u061b", "\u061d", "\u200d", "\u2010", "\u2029", "\u202f", "\u2065", "\u206a"]) {
      expect(checkDisplayName(`Nicole${neighbour}N`).ok, `U+${neighbour.codePointAt(0)!.toString(16)}`).toBe(true);
    }
  });

  it("needs at least one letter or number: a name of invisible characters or punctuation is not a name", () => {
    for (const value of ["\u200b", "\u200b\u200b\u200b", "\u200c\u200d", "\u2060", "\u00ad", "\u3164", "\u115f\u1160", "\uffa0 \u3164", "...", "-", "— ·", "🙂", "\u200b \u200b"]) {
      expect(checkDisplayName(value), JSON.stringify(value)).toEqual({ ok: false, problem: "no-letter" });
    }
    // One letter or digit, in any script, is enough.
    for (const value of ["N", "7", "李", "Ω", "م", "٣", "🙂 Z", "\u200bA\u200b", "O\u2019Brien", "D. -", "\u3164A", "한\u1160"]) {
      expect(checkDisplayName(value).ok, JSON.stringify(value)).toBe(true);
    }
  });

  it("keeps the joiners that some scripts and emoji need", () => {
    // Persian with a zero-width non-joiner; an emoji sequence with zero-width joiners beside a name.
    expect(normalizeDisplayName("می\u200cخواهم")).toBe("می\u200cخواهم");
    expect(normalizeDisplayName("Ada 👩\u200d💻")).toBe("Ada 👩\u200d💻");
  });

  it("says which rule a refused name broke", () => {
    expect(checkDisplayName("")).toEqual({ ok: false, problem: "empty" });
    expect(checkDisplayName("   ")).toEqual({ ok: false, problem: "empty" });
    // A byte-order mark counts as whitespace, so a name of nothing else is empty.
    expect(checkDisplayName("\ufeff \ufeff")).toEqual({ ok: false, problem: "empty" });
    expect(checkDisplayName(42)).toEqual({ ok: false, problem: "empty" });
    expect(checkDisplayName("x".repeat(DISPLAY_NAME_MAX + 1))).toEqual({ ok: false, problem: "too-long" });
    expect(checkDisplayName("a\nb")).toEqual({ ok: false, problem: "control" });
    expect(checkDisplayName("  Nicole   Nibeza ")).toEqual({ ok: true, name: "Nicole Nibeza" });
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
    expect(issue("\u200b\u200b")).toBe("Use a name with at least one letter or number.");
    expect(issue("...")).toBe("Use a name with at least one letter or number.");
    expect(issue("Nicole\u202e")).toBe("Remove the hidden formatting characters from the name.");
  });

  it("is the rule at sign-up too", () => {
    const base = { email: "nicole@example.test", password: "correct horse battery staple" };
    expect(signUpSchema.parse({ ...base, name: "  Nicole   Nibeza " }).name).toBe("Nicole Nibeza");
    const problem = (name: unknown) => {
      const result = signUpSchema.safeParse({ ...base, name });
      return result.success ? null : result.error.issues[0]?.message;
    };
    expect(problem("")).toBe("Enter your name.");
    expect(problem("x".repeat(101))).toBe("Use at most 100 characters, on one line.");
    expect(problem("\u200b")).toBe("Use a name with at least one letter or number.");
    expect(problem("Nicole\u2066")).toBe("Remove the hidden formatting characters from the name.");
    expect(problem("two\nlines")).toBe("Use at most 100 characters, on one line.");
  });

  it("has a name and nothing else: no email, image, role or id can ride along", () => {
    const parsed = profileSchema.parse({ name: "Nicole", email: "attacker@example.test", image: "https://evil.test/x.png", emailVerified: true, id: "someone-else" });
    expect(parsed).toEqual({ name: "Nicole" });
  });
});
