import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { TOP_LEVEL_ROUTES } from "@/config/routes";
import type { TenantGateDecision } from "@/server/tenant/gate";

/**
 * The proxy's decisions, with the database check replaced by a stub. What
 * the real check answers is covered by the integration tests
 * (tenant-gate.test.ts) and, end to end, by the browser tests.
 */
const gate = vi.hoisted(() => ({
  tenantGate: vi.fn<(headers: Headers, slug: string, rest?: readonly string[]) => Promise<TenantGateDecision>>(),
}));
vi.mock("@/server/tenant/gate", () => gate);

const { proxy } = await import("./proxy");

const ORIGIN = "http://localhost:3000";
const SESSION = "nexus.session_token=abc.def";

function request(path: string, cookie?: string) {
  return new NextRequest(`${ORIGIN}${path}`, cookie ? { headers: { cookie } } : undefined);
}

type Outcome =
  | { kind: "pass" }
  | { kind: "redirect"; status: number; location: string }
  | { kind: "not-found"; status: number; rewrite: string };

async function outcome(path: string, cookie?: string): Promise<Outcome> {
  const response = await proxy(request(path, cookie));
  const location = response.headers.get("location");
  if (location) return { kind: "redirect", status: response.status, location: location.replace(ORIGIN, "") };
  const rewrite = response.headers.get("x-middleware-rewrite");
  if (rewrite) return { kind: "not-found", status: response.status, rewrite: rewrite.replace(ORIGIN, "") };
  expect(response.headers.get("x-middleware-next")).toBe("1");
  return { kind: "pass" };
}

const routesWith = (access: string) =>
  Object.entries(TOP_LEVEL_ROUTES)
    .filter(([, value]) => value === access)
    .map(([name]) => `/${name}`);

beforeEach(() => {
  gate.tenantGate.mockReset();
  // Anything that reaches the gate unexpectedly is refused.
  gate.tenantGate.mockResolvedValue("not_found");
});

describe("public routes", () => {
  it.each(routesWith("public"))("%s is served signed out, signed in, and beneath it", async (path) => {
    expect(await outcome(path)).toEqual({ kind: "pass" });
    expect(await outcome(path, SESSION)).toEqual({ kind: "pass" });
    if (path !== "/") expect(await outcome(`${path}/below`)).toEqual({ kind: "pass" });
    expect(gate.tenantGate).not.toHaveBeenCalled();
  });

  it("a query string does not change the class", async () => {
    expect(await outcome("/invite?token=abc")).toEqual({ kind: "pass" });
    expect(await outcome("/sign-in?next=%2Facme")).toEqual({ kind: "pass" });
  });
});

describe("authenticated routes that are not organizations", () => {
  it.each(routesWith("authenticated"))("%s redirects to sign-in without a session cookie", async (path) => {
    expect(await outcome(path)).toEqual({
      kind: "redirect",
      status: 307,
      location: `/sign-in?next=${encodeURIComponent(path)}`,
    });
    expect(await outcome(`${path}/new?x=1`)).toMatchObject({
      kind: "redirect",
      location: `/sign-in?next=${encodeURIComponent(`${path}/new?x=1`)}`,
    });
  });

  it.each(routesWith("authenticated"))("%s never asks for organization membership", async (path) => {
    // Even though the stubbed gate would refuse, these pass: it is not consulted.
    expect(await outcome(path, SESSION)).toEqual({ kind: "pass" });
    expect(await outcome(`${path}/new`, SESSION)).toEqual({ kind: "pass" });
    expect(gate.tenantGate).not.toHaveBeenCalled();
  });

  it("accepts the secure-prefixed cookie name used over https", async () => {
    expect(await outcome("/account", "__Secure-nexus.session_token=abc")).toEqual({ kind: "pass" });
    // Some other cookie is not a session.
    expect(await outcome("/account", "theme=dark; other.session_token=abc")).toMatchObject({ kind: "redirect" });
  });
});

describe("organization routes", () => {
  const paths = ["/acme", "/acme/members", "/acme/settings", "/acme/projects/123/tasks"];

  it.each(paths)("%s redirects to sign-in without a session cookie, and the database is not asked", async (path) => {
    expect(await outcome(path)).toEqual({
      kind: "redirect",
      status: 307,
      location: `/sign-in?next=${encodeURIComponent(path)}`,
    });
    expect(gate.tenantGate).not.toHaveBeenCalled();
  });

  it.each(paths)("%s is served to an active member", async (path) => {
    gate.tenantGate.mockResolvedValue("member");
    expect(await outcome(path, SESSION)).toEqual({ kind: "pass" });
    expect(gate.tenantGate).toHaveBeenCalledTimes(1);
    expect(gate.tenantGate.mock.calls[0]![1]).toBe("acme");
  });

  it.each(paths)("%s is a 404 for a signed-in user who is not an active member", async (path) => {
    gate.tenantGate.mockResolvedValue("not_found");
    expect(await outcome(path, SESSION)).toEqual({ kind: "not-found", status: 404, rewrite: "/_/not-found" });
  });

  it("a cookie that is not a valid session is treated as signed out", async () => {
    gate.tenantGate.mockResolvedValue("signed_out");
    expect(await outcome("/acme/members", SESSION)).toEqual({
      kind: "redirect",
      status: 307,
      location: "/sign-in?next=%2Facme%2Fmembers",
    });
  });

  it("the gate receives the request's own headers, so the session it checks is the caller's", async () => {
    gate.tenantGate.mockResolvedValue("member");
    await proxy(request("/acme", SESSION));
    expect(gate.tenantGate.mock.calls[0]![0].get("cookie")).toBe(SESSION);
  });

  it("a refused request that is not a page read is answered 404 here and goes no further", async () => {
    gate.tenantGate.mockResolvedValue("not_found");
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      const response = await proxy(
        new NextRequest(`${ORIGIN}/acme/projects/p1`, { method, headers: { cookie: SESSION, "next-action": "abc123" } }),
      );
      expect(response.status, method).toBe(404);
      // Not passed on to the application, and not rewritten to another route.
      expect(response.headers.get("x-middleware-next"), method).toBeNull();
      expect(response.headers.get("x-middleware-rewrite"), method).toBeNull();
      expect(await response.text()).toBe("");
    }
    // A member's own action request is passed through untouched.
    gate.tenantGate.mockResolvedValue("member");
    const allowed = await proxy(new NextRequest(`${ORIGIN}/acme/projects/p1`, { method: "POST", headers: { cookie: SESSION } }));
    expect(allowed.headers.get("x-middleware-next")).toBe("1");
  });

  it("a signed-out action request is redirected like any other", async () => {
    const response = await proxy(new NextRequest(`${ORIGIN}/acme/projects/p1`, { method: "POST" }));
    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toContain("/sign-in?next=");
    expect(gate.tenantGate).not.toHaveBeenCalled();
  });
  it("the gate is told which resource inside the organization the path names", async () => {
    gate.tenantGate.mockResolvedValue("member");
    const expected: [string, string[]][] = [
      ["/acme", []],
      ["/acme/projects", ["projects"]],
      ["/acme/projects/new", ["projects", "new"]],
      ["/acme/projects/018f2b6c-7a10-7000-8000-000000000001", ["projects", "018f2b6c-7a10-7000-8000-000000000001"]],
      ["/acme/projects/p1/tasks/t1?x=1", ["projects", "p1", "tasks", "t1"]],
      ["/acme/%70rojects/p1", ["projects", "p1"]],
    ];
    for (const [path, rest] of expected) {
      gate.tenantGate.mockClear();
      await proxy(request(path, SESSION));
      expect(gate.tenantGate.mock.calls[0]!.slice(1), path).toEqual(["acme", rest]);
    }
  });

  it("a project or task the gate refuses is the same 404 as a refused organization", async () => {
    gate.tenantGate.mockResolvedValue("not_found");
    const answers = await Promise.all(
      ["/acme", "/acme/projects/p1", "/acme/projects/p1/edit", "/acme/projects/p1/tasks/t1", "/other/projects/p1"].map((path) =>
        outcome(path, SESSION),
      ),
    );
    expect(new Set(answers.map((answer) => JSON.stringify(answer)))).toEqual(
      new Set([JSON.stringify({ kind: "not-found", status: 404, rewrite: "/_/not-found" })]),
    );
  });

  it("the response for a refused organization does not depend on which one was asked for", async () => {
    const answers = await Promise.all(
      ["/acme", "/does-not-exist", "/acme/members", "/x"].map((path) => outcome(path, SESSION)),
    );
    expect(new Set(answers.map((answer) => JSON.stringify(answer))).size).toBe(1);
  });

  it("a failure of the membership check is not served as success", async () => {
    gate.tenantGate.mockRejectedValue(new Error("database unavailable"));
    await expect(proxy(request("/acme", SESSION))).rejects.toThrow("database unavailable");
  });
});

describe("unknown and unclassified paths fail safely", () => {
  const unknown = ["/dashboard", "/admin/users", "/Organizations", "/%61ccount", "/%E0%A4%A", "/constructor", "/a/b/c/d"];

  it.each(unknown)("%s: sign-in when signed out", async (path) => {
    expect(await outcome(path)).toMatchObject({ kind: "redirect", status: 307 });
  });

  it.each(unknown)("%s: 404 when signed in, decided by the membership check", async (path) => {
    expect(await outcome(path, SESSION)).toMatchObject({ kind: "not-found", status: 404 });
    expect(gate.tenantGate).toHaveBeenCalledTimes(1);
  });

  it("a path only passes as a tenant route when the membership check says member", async () => {
    for (const decision of ["not_found", "signed_out"] as const) {
      gate.tenantGate.mockResolvedValue(decision);
      expect((await outcome("/dashboard", SESSION)).kind).not.toBe("pass");
    }
  });
});
