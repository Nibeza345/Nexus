import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import {
  generateInvitationToken,
  hashInvitationToken,
  INVITATION_LIFETIME_MS,
  INVITATION_MAX_SENDS,
  INVITATION_RESEND_COOLDOWN_MS,
  isInvitationToken,
  maskEmail,
  normalizeEmail,
} from "./invitation-token";

describe("generateInvitationToken", () => {
  it("produces 256 bits as 43 URL-safe characters", () => {
    const { token } = generateInvitationToken();
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(Buffer.from(token, "base64url")).toHaveLength(32);
    expect(encodeURIComponent(token)).toBe(token);
  });

  it("returns the SHA-256 of the token as its hash, and nothing that reveals the token", () => {
    const { token, tokenHash } = generateInvitationToken();
    expect(tokenHash).toBe(createHash("sha256").update(token).digest("hex"));
    expect(tokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(tokenHash).not.toContain(token);
  });

  it("never repeats", () => {
    const tokens = new Set(Array.from({ length: 2000 }, () => generateInvitationToken().token));
    expect(tokens.size).toBe(2000);
  });

  it("hashing is deterministic and sensitive to every character", () => {
    const { token } = generateInvitationToken();
    const altered = `${token.slice(0, -1)}${token.endsWith("A") ? "B" : "A"}`;
    expect(hashInvitationToken(token)).toBe(hashInvitationToken(token));
    expect(hashInvitationToken(altered)).not.toBe(hashInvitationToken(token));
  });
});

describe("isInvitationToken", () => {
  it("accepts a generated token", () => {
    expect(isInvitationToken(generateInvitationToken().token)).toBe(true);
  });

  it.each([
    "",
    "short",
    "a".repeat(42),
    "a".repeat(44),
    `${"a".repeat(42)}!`,
    `${"a".repeat(42)}/`,
    `${"a".repeat(42)}+`,
    `${"a".repeat(42)} `,
    "../../../../../../../../../../../../etc/pass",
    "' OR '1'='1' --aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    null,
    undefined,
    42,
    ["a".repeat(43)],
  ])("rejects %j", (value) => {
    expect(isInvitationToken(value)).toBe(false);
  });
});

describe("normalizeEmail", () => {
  it("trims and lowercases", () => {
    expect(normalizeEmail("  Amina.Keza@Example.COM ")).toBe("amina.keza@example.com");
  });
});

describe("maskEmail", () => {
  it("keeps the first character and the domain", () => {
    expect(maskEmail("amina.keza@example.com")).toBe("a••••@example.com");
    expect(maskEmail("x@y.test")).toBe("x••••@y.test");
  });

  it("does not echo input that is not an email address", () => {
    expect(maskEmail("no-at-sign")).toBe("••••");
    expect(maskEmail("@example.com")).toBe("••••");
  });
});

describe("limits", () => {
  it("are the approved values", () => {
    expect(INVITATION_LIFETIME_MS).toBe(7 * 24 * 60 * 60 * 1000);
    expect(INVITATION_RESEND_COOLDOWN_MS).toBe(60_000);
    expect(INVITATION_MAX_SENDS).toBe(5);
  });
});
