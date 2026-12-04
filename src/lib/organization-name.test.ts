import { describe, expect, it } from "vitest";

import { createOrganizationSchema, organizationSettingsSchema } from "@/features/organizations/schemas";

import { hasLineOrDirectionControls, normalizeOrganizationName, ORGANIZATION_NAME_MAX } from "./organization-name";

describe("normalizeOrganizationName", () => {
  it("trims, and keeps ordinary names in any script, with punctuation", () => {
    expect(normalizeOrganizationName("  Acme Trading  ")).toBe("Acme Trading");
    expect(normalizeOrganizationName("Müller & Söhne GmbH")).toBe("Müller & Söhne GmbH");
    expect(normalizeOrganizationName("株式会社ネクサス")).toBe("株式会社ネクサス");
    expect(normalizeOrganizationName("A1")).toBe("A1");
    expect(normalizeOrganizationName("x".repeat(ORGANIZATION_NAME_MAX))).toHaveLength(ORGANIZATION_NAME_MAX);
  });

  it("refuses a name that is too short, too long, or not text", () => {
    for (const value of ["", " ", "A", " A ", "x".repeat(ORGANIZATION_NAME_MAX + 1), null, undefined, 7, {}, ["Acme"]]) {
      expect(normalizeOrganizationName(value), JSON.stringify(value)).toBeNull();
    }
  });

  it("refuses line breaks and other control characters: the name goes into email subjects and bodies", () => {
    for (const value of ["Acme\nBcc: victim@example.test", "Acme\r\nSubject: Hello", "Acme\tLtd", "Acme\u0000", "Acme\u001b[31m", "\u007fAcme"]) {
      expect(normalizeOrganizationName(value), JSON.stringify(value)).toBeNull();
      expect(hasLineOrDirectionControls(value)).toBe(true);
    }
  });

  it("refuses characters that change the direction of the surrounding text", () => {
    for (const control of ["\u061c", "\u200e", "\u200f", "\u202a", "\u202b", "\u202c", "\u202d", "\u202e", "\u2066", "\u2067", "\u2068", "\u2069"]) {
      expect(normalizeOrganizationName(`Acme${control}Ltd`), `U+${control.codePointAt(0)!.toString(16)}`).toBeNull();
    }
    // Neighbouring code points, and the joiners some scripts need, are fine.
    for (const neighbour of ["\u061b", "\u200d", "\u200c", "\u2010", "\u202f", "\u2065", "\u206a"]) {
      expect(normalizeOrganizationName(`Acme${neighbour}Ltd`), `U+${neighbour.codePointAt(0)!.toString(16)}`).not.toBeNull();
    }
  });
});

describe("the organization forms", () => {
  const MESSAGE = "Use one line of plain text, without hidden formatting characters.";

  it("apply the rule when an organization is created", () => {
    const issue = (name: string) => {
      const result = createOrganizationSchema.safeParse({ name, slug: "acme-trading" });
      return result.success ? null : result.error.issues[0]?.message;
    };
    expect(issue("Acme Trading")).toBeNull();
    expect(issue("Acme\nTrading")).toBe(MESSAGE);
    expect(issue("Acme\u202eTrading")).toBe(MESSAGE);
    expect(issue("A")).toBe("Use at least 2 characters.");
  });

  it("apply the rule when its settings are saved", () => {
    const issue = (name: string) => {
      const result = organizationSettingsSchema.safeParse({ name, brandColor: "", currency: "USD", timezone: "UTC" });
      return result.success ? null : result.error.issues[0]?.message;
    };
    expect(issue("Acme Trading")).toBeNull();
    expect(issue("Acme\r\nTrading")).toBe(MESSAGE);
    expect(issue("Acme\u2066Trading")).toBe(MESSAGE);
  });
});