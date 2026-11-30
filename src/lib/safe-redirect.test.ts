import { describe, expect, it } from "vitest";

import { safeRedirectPath } from "./safe-redirect";

const FALLBACK = "/account";

describe("safeRedirectPath", () => {
  it.each([
    ["/account", "/account"],
    ["/acme/projects?status=active", "/acme/projects?status=active"],
    ["/acme/tasks#task-1", "/acme/tasks#task-1"],
    ["/", "/"],
  ])("keeps the same-origin path %s", (input, expected) => {
    expect(safeRedirectPath(input, FALLBACK)).toBe(expected);
  });

  it.each([
    ["an absolute URL", "https://evil.example/login"],
    ["a protocol-relative URL", "//evil.example"],
    ["a backslash protocol-relative URL", "/\\evil.example"],
    ["a backslash anywhere", "/ok\\..\\evil"],
    ["a javascript: URL", "javascript:alert(1)"],
    ["a data: URL", "data:text/html,<script>alert(1)</script>"],
    ["a relative path", "account"],
    ["an empty string", ""],
    ["a tab character", "/\tevil.example"],
    ["a newline", "/account\nSet-Cookie: x=1"],
    ["a null byte", "/account\u0000"],
    ["an encoded-slash trick that stays a path", "/%2F%2Fevil.example"],
  ])("rejects or neutralises %s", (_label, input) => {
    const result = safeRedirectPath(input, FALLBACK);
    expect(result.startsWith("/")).toBe(true);
    expect(result.startsWith("//")).toBe(false);
    expect(new URL(result, "https://nexus.example.com").origin).toBe("https://nexus.example.com");
  });

  it.each([undefined, null, 42, ["/account"], { path: "/account" }])(
    "returns the fallback for the non-string %j",
    (input) => {
      expect(safeRedirectPath(input, FALLBACK)).toBe(FALLBACK);
    },
  );

  it("returns the fallback for an over-long value", () => {
    expect(safeRedirectPath(`/${"a".repeat(3000)}`, FALLBACK)).toBe(FALLBACK);
  });

  it("normalises dot segments instead of passing them through", () => {
    expect(safeRedirectPath("/a/../../account", FALLBACK)).toBe("/account");
  });
});
