import { describe, expect, it } from "vitest";

import { FRESH_SESSION_SECONDS, isFreshSession } from "./freshness";

const NOW = new Date("2026-11-27T12:00:00.000Z");
const secondsAgo = (seconds: number) => new Date(NOW.getTime() - seconds * 1000);

describe("isFreshSession", () => {
  it("accepts a session created within the last ten minutes", () => {
    expect(FRESH_SESSION_SECONDS).toBe(600);
    for (const age of [0, 1, 59, 300, 599, 600]) {
      expect(isFreshSession(secondsAgo(age), NOW), `${age}s`).toBe(true);
    }
  });

  it("rejects an older session", () => {
    for (const age of [601, 3600, 86_400, 6 * 86_400]) {
      expect(isFreshSession(secondsAgo(age), NOW), `${age}s`).toBe(false);
    }
  });

  it("rejects a creation time in the future", () => {
    expect(isFreshSession(secondsAgo(-1), NOW)).toBe(false);
    expect(isFreshSession(secondsAgo(-3600), NOW)).toBe(false);
  });

  it("rejects an invalid date", () => {
    expect(isFreshSession(new Date("not a date"), NOW)).toBe(false);
  });
});
