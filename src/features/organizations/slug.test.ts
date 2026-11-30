import { readdirSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { RESERVED_SLUGS, slugify, slugProblem, SLUG_PATTERN } from "./slug";

describe("slugProblem", () => {
  it.each(["acme", "acme-inc", "a1b", "0-0", "abc", "a".repeat(48), "team-42-west"])(
    "accepts %j",
    (slug) => {
      expect(slugProblem(slug)).toBeNull();
    },
  );

  it.each([
    ["uppercase", "Acme"],
    ["spaces", "acme inc"],
    ["an underscore", "acme_inc"],
    ["a leading hyphen", "-acme"],
    ["a trailing hyphen", "acme-"],
    ["a double hyphen", "acme--inc"],
    ["two characters", "ab"],
    ["49 characters", "a".repeat(49)],
    ["a dot", "acme.inc"],
    ["a slash", "acme/inc"],
    ["path traversal", "../admin"],
    ["an encoded slash", "acme%2finc"],
    ["a query string", "acme?x=1"],
    ["a null byte", "acme\u0000"],
    ["a newline", "acme\n"],
    ["unicode letters", "acmé"],
    ["an empty string", ""],
  ])("rejects a slug with %s", (_label, slug) => {
    expect(slugProblem(slug)).toBe("slug_invalid");
  });

  it.each([...RESERVED_SLUGS].filter((slug) => SLUG_PATTERN.test(slug)))(
    "rejects the reserved slug %j",
    (slug) => {
      expect(slugProblem(slug)).toBe("slug_reserved");
    },
  );

  it("matches the database CHECK constraint's pattern", () => {
    // Same expression as organizations_slug_format_check in the migration.
    expect(SLUG_PATTERN.source).toBe("^[a-z0-9][a-z0-9-]{1,46}[a-z0-9]$");
  });
});

describe("reserved slugs cover every top-level route", () => {
  it("each directory directly under src/app is reserved", () => {
    const segments = readdirSync("src/app", { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .flatMap((entry) => {
        // A route group "(name)" adds no URL segment: its children are top-level.
        if (/^\(.+\)$/.test(entry.name)) {
          return readdirSync(`src/app/${entry.name}`, { withFileTypes: true })
            .filter((child) => child.isDirectory())
            .map((child) => child.name);
        }
        return [entry.name];
      })
      // Dynamic segments ("[orgSlug]") are the slug itself, not a fixed name.
      .filter((name) => !name.startsWith("[") && !name.startsWith("_") && !name.startsWith("@"));

    expect(segments.length).toBeGreaterThan(5);
    const unreserved = segments.filter((segment) => !RESERVED_SLUGS.has(segment));
    expect(unreserved, "add these to RESERVED_SLUGS").toEqual([]);
  });
});

describe("slugify", () => {
  it.each([
    ["Acme Inc.", "acme-inc"],
    ["  Kigali   Coffee  Co  ", "kigali-coffee-co"],
    ["Café Zürich", "cafe-zurich"],
    ["R&D / Labs", "r-d-labs"],
    ["---", ""],
    ["日本", ""],
    ["A", "a"],
  ])("%j -> %j", (name, expected) => {
    expect(slugify(name)).toBe(expected);
  });

  it("never exceeds the maximum length or ends with a hyphen", () => {
    const result = slugify(`${"word ".repeat(20)}`);
    expect(result.length).toBeLessThanOrEqual(48);
    expect(result.endsWith("-")).toBe(false);
  });

  it("produces a valid slug whenever the result is long enough", () => {
    for (const name of ["Acme Inc.", "Northwind Traders", "42 Solutions", "Büro & Söhne GmbH"]) {
      expect(slugProblem(slugify(name)), name).toBeNull();
    }
  });
});
