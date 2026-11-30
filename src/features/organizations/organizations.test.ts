import { afterEach, describe, expect, it, vi } from "vitest";

import { DomainError, domainErrorReasons } from "@/server/errors";

import { failureState, GENERIC_FAILURE, reasonMessages } from "./messages";
import { organizationNoticeFor, organizationNotices, withNotice } from "./notices";
import { CURRENCIES, CURRENCY_CODES, isTimeZone, timeZones } from "./options";
import {
  changeRoleSchema,
  createOrganizationSchema,
  deleteOrganizationSchema,
  memberActionSchema,
  organizationSettingsSchema,
} from "./schemas";

const MEMBER_ID = "0193a5e2-7c1b-7d4e-9f3a-2b6c8d0e1f42";

describe("createOrganizationSchema", () => {
  it("trims the name and accepts a valid address", () => {
    expect(createOrganizationSchema.parse({ name: "  Acme Trading ", slug: "acme-trading" })).toEqual({
      name: "Acme Trading",
      slug: "acme-trading",
    });
  });

  it.each([
    ["a one-letter name", { name: "A", slug: "acme" }, "name"],
    ["an over-long name", { name: "x".repeat(81), slug: "acme" }, "name"],
    ["an uppercase address", { name: "Acme", slug: "Acme" }, "slug"],
    ["a reserved address", { name: "Acme", slug: "settings" }, "slug"],
    ["a too-short address", { name: "Acme", slug: "ab" }, "slug"],
    ["a missing address", { name: "Acme" }, "slug"],
  ])("rejects %s on the right field", (_label, input, field) => {
    const result = createOrganizationSchema.safeParse(input);
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error.issues[0]?.path[0]).toBe(field);
  });

  it("does not silently lowercase an address: what the user typed is what is judged", () => {
    expect(createOrganizationSchema.safeParse({ name: "Acme", slug: "ACME" }).success).toBe(false);
  });
});

describe("organizationSettingsSchema", () => {
  const valid = { name: "Acme", brandColor: "#4F46E5", currency: "EUR", timezone: "Europe/Berlin" };

  it("normalises the colour to lowercase and an empty colour to null", () => {
    expect(organizationSettingsSchema.parse(valid).brandColor).toBe("#4f46e5");
    expect(organizationSettingsSchema.parse({ ...valid, brandColor: "  " }).brandColor).toBeNull();
  });

  it.each(["red", "#fff", "#12345g", "4f46e5", "#4f46e5ff", "url(javascript:alert(1))", "#4f46e5;background:url(x)"])(
    "rejects the colour %j",
    (brandColor) => {
      expect(organizationSettingsSchema.safeParse({ ...valid, brandColor }).success).toBe(false);
    },
  );

  it("accepts only currencies from the offered list", () => {
    for (const code of CURRENCY_CODES) {
      expect(organizationSettingsSchema.safeParse({ ...valid, currency: code }).success, code).toBe(true);
    }
    for (const currency of ["eur", "XXX", "EURO", "", "US"]) {
      expect(organizationSettingsSchema.safeParse({ ...valid, currency }).success, currency).toBe(false);
    }
  });

  it("accepts only real time zones", () => {
    for (const timezone of ["UTC", "Africa/Kigali", "America/New_York"]) {
      expect(organizationSettingsSchema.safeParse({ ...valid, timezone }).success, timezone).toBe(true);
    }
    for (const timezone of ["Mars/Olympus", "", "utc+2", "Europe/"]) {
      expect(organizationSettingsSchema.safeParse({ ...valid, timezone }).success, timezone).toBe(false);
    }
  });
});

describe("member schemas", () => {
  it("require a UUID member id", () => {
    expect(memberActionSchema.safeParse({ memberId: MEMBER_ID }).success).toBe(true);
    for (const memberId of ["", "1", "1 OR 1=1", "../x", `${MEMBER_ID}x`]) {
      expect(memberActionSchema.safeParse({ memberId }).success, memberId).toBe(false);
    }
  });

  it("accept exactly the four roles", () => {
    for (const role of ["OWNER", "ADMIN", "MANAGER", "EMPLOYEE"]) {
      expect(changeRoleSchema.safeParse({ memberId: MEMBER_ID, role }).success, role).toBe(true);
    }
    for (const role of ["owner", "SUPERADMIN", "", "ROOT"]) {
      expect(changeRoleSchema.safeParse({ memberId: MEMBER_ID, role }).success, role).toBe(false);
    }
  });

  it("bound the delete confirmation", () => {
    expect(deleteOrganizationSchema.safeParse({ confirmation: "acme" }).success).toBe(true);
    expect(deleteOrganizationSchema.safeParse({ confirmation: "x".repeat(101) }).success).toBe(false);
  });
});

describe("options", () => {
  it("offers unique three-letter uppercase currency codes", () => {
    expect(new Set(CURRENCY_CODES).size).toBe(CURRENCIES.length);
    for (const code of CURRENCY_CODES) expect(code).toMatch(/^[A-Z]{3}$/);
  });

  it("lists UTC first and only valid zones", () => {
    const zones = timeZones();
    expect(zones[0]).toBe("UTC");
    expect(zones.length).toBeGreaterThan(100);
    expect(new Set(zones).size).toBe(zones.length);
    expect(isTimeZone("Africa/Kigali")).toBe(true);
    expect(isTimeZone("Not/AZone")).toBe(false);
  });
});

describe("failureState", () => {
  afterEach(() => vi.restoreAllMocks());

  it("has copy for every reason the business layer can give", () => {
    for (const reason of domainErrorReasons) {
      expect(reasonMessages[reason], reason).toMatch(/\S/);
    }
    expect(Object.keys(reasonMessages).sort()).toEqual([...domainErrorReasons].sort());
  });

  it("turns a DomainError into its message and reason", () => {
    expect(failureState(new DomainError("conflict", "last_owner"), "leave")).toEqual({
      status: "error",
      code: "last_owner",
      message: reasonMessages.last_owner,
    });
  });

  it("replaces anything else with a generic message and never echoes it", () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const secrets = [
      new Error('Invalid `prisma.organizationMember.update()` invocation: password="s3cret" at 10.0.0.5'),
      Object.assign(new Error("db"), { code: "P2003", meta: { detail: "Failing row contains (token-abc)" } }),
      "a raw string with SELECT * FROM users",
      { message: "object error", stack: "at secretFunction (/srv/app/secret.ts:1)" },
      null,
    ];

    for (const error of secrets) {
      const state = failureState(error, "changeMemberRole");
      expect(state).toEqual({ status: "error", code: "unknown", message: GENERIC_FAILURE });
      expect(JSON.stringify(state)).not.toMatch(/prisma|s3cret|10\.0\.0\.5|token-abc|SELECT|secret\.ts/);
    }
    // The log records what kind of thing failed, not its message or details.
    for (const [, details] of log.mock.calls) {
      expect(JSON.stringify(details)).not.toMatch(/s3cret|token-abc|SELECT|10\.0\.0\.5/);
    }
    expect(log).toHaveBeenCalledTimes(secrets.length);
  });

  it("does not log refusals that are part of normal operation", () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    failureState(new DomainError("forbidden", "insufficient_role"), "suspendMember");
    expect(log).not.toHaveBeenCalled();
  });
});

describe("organization notices", () => {
  it("returns the message for each known key and nothing for anything else", () => {
    for (const [key, message] of Object.entries(organizationNotices)) {
      expect(organizationNoticeFor(key)).toBe(message);
    }
    for (const value of ["nope", "", "<script>", "constructor", "__proto__", undefined, null, 1, ["created"]]) {
      expect(organizationNoticeFor(value)).toBeUndefined();
    }
  });

  it("builds a path with a notice", () => {
    expect(withNotice("/acme/members", "role-changed")).toBe("/acme/members?notice=role-changed");
  });
});
