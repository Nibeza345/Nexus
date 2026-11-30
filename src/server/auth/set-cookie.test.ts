import { describe, expect, it } from "vitest";

import { parseSetCookie } from "./set-cookie";

describe("parseSetCookie", () => {
  it("parses a session cookie as Better Auth emits it", () => {
    expect(
      parseSetCookie(
        "nexus.session_token=abc123.sig%2Bnature%3D; Max-Age=604800; Path=/; HttpOnly; SameSite=Lax",
      ),
    ).toEqual({
      name: "nexus.session_token",
      value: "abc123.sig+nature=",
      httpOnly: true,
      secure: false,
      path: "/",
      maxAge: 604800,
      sameSite: "lax",
    });
  });

  it("parses the Secure attribute and the __Secure- prefix", () => {
    const cookie = parseSetCookie(
      "__Secure-nexus.session_token=t.s; Max-Age=604800; Path=/; HttpOnly; Secure; SameSite=Lax",
    );
    expect(cookie).toMatchObject({
      name: "__Secure-nexus.session_token",
      secure: true,
      httpOnly: true,
    });
  });

  it("parses a deletion (empty value, Max-Age=0)", () => {
    const cookie = parseSetCookie("nexus.session_token=; Max-Age=0; Path=/; HttpOnly; SameSite=Lax");
    expect(cookie).toMatchObject({ name: "nexus.session_token", value: "", maxAge: 0 });
  });

  it("keeps '=' characters inside the value", () => {
    expect(parseSetCookie("a=b=c==; Path=/")).toMatchObject({ name: "a", value: "b=c==" });
  });

  it("is case-insensitive about attribute names and parses Expires and Domain", () => {
    const cookie = parseSetCookie(
      "a=b; EXPIRES=Wed, 21 Oct 2026 07:28:00 GMT; domain=example.com; httponly; SECURE; samesite=Strict",
    );
    expect(cookie).toMatchObject({
      domain: "example.com",
      httpOnly: true,
      secure: true,
      sameSite: "strict",
    });
    expect(cookie?.expires?.toISOString()).toBe("2026-10-21T07:28:00.000Z");
  });

  it("keeps a value that is not valid percent-encoding as-is", () => {
    expect(parseSetCookie("a=100%; Path=/")).toMatchObject({ value: "100%" });
  });

  it("ignores unknown attributes and invalid numbers", () => {
    const cookie = parseSetCookie("a=b; Max-Age=soon; Priority=High; SameSite=Whatever");
    expect(cookie).toEqual({ name: "a", value: "b", httpOnly: false, secure: false });
  });

  it.each(["", "novalue", "=nameless; Path=/", "; Path=/"])("returns null for %j", (header) => {
    expect(parseSetCookie(header)).toBeNull();
  });
});
