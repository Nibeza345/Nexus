import { describe, expect, it } from "vitest";

import { accountNoticeFor, accountNotices, accountPathWithNotice } from "./notices";

describe("accountNoticeFor", () => {
  it("returns the message for every known key", () => {
    for (const [key, message] of Object.entries(accountNotices)) {
      expect(accountNoticeFor(key)).toBe(message);
    }
  });

  it.each([
    "unknown",
    "",
    "<script>alert(1)</script>",
    "constructor",
    "__proto__",
    "toString",
    undefined,
    null,
    42,
    ["verified"],
  ])("returns nothing for %j, so URL text is never rendered", (value) => {
    expect(accountNoticeFor(value)).toBeUndefined();
  });
});

describe("accountPathWithNotice", () => {
  it("builds the account URL for a notice", () => {
    expect(accountPathWithNotice("password-changed")).toBe("/account?notice=password-changed");
  });
});
