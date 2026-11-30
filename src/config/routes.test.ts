import { existsSync, readdirSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { RESERVED_SLUGS, slugProblem } from "@/features/organizations/slug";

import { classifyPath, TOP_LEVEL_ROUTE_NAMES, TOP_LEVEL_ROUTES } from "./routes";

const APP = "src/app";
const isGroup = (name: string) => /^\(.+\)$/.test(name);
const isPrivate = (name: string) => name.startsWith("_") || name.startsWith("@");

/** Top-level URL segments that `src/app` actually defines, route groups flattened. */
function topLevelSegments(directory = APP): string[] {
  return readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !isPrivate(entry.name))
    .flatMap((entry) => (isGroup(entry.name) ? topLevelSegments(`${directory}/${entry.name}`) : [entry.name]));
}

describe("the route table matches the application", () => {
  const segments = topLevelSegments();
  const fixed = segments.filter((name) => !name.startsWith("["));
  const dynamic = segments.filter((name) => name.startsWith("["));

  it("every top-level route in src/app is classified", () => {
    const unclassified = fixed.filter((name) => !Object.hasOwn(TOP_LEVEL_ROUTES, name));
    expect(
      unclassified,
      "These routes exist in src/app but have no access class. Add them to TOP_LEVEL_ROUTES in " +
        "src/config/routes.ts, or they will be treated as organization addresses and answer 404.",
    ).toEqual([]);
  });

  it("every classified route exists, so the table carries no stale entries", () => {
    const missing = TOP_LEVEL_ROUTE_NAMES.filter((name) => !fixed.includes(name));
    expect(missing, "These are classified in TOP_LEVEL_ROUTES but src/app has no such route.").toEqual([]);
    expect(existsSync(`${APP}/page.tsx`), "the home page").toBe(true);
    expect(fixed.length).toBeGreaterThan(8);
  });

  it("the organization route is the only dynamic segment at the root", () => {
    // A second root-level dynamic route would be ambiguous with `/<slug>`.
    expect(dynamic).toEqual(["[orgSlug]"]);
  });

  it("the proxy file exists where Next.js looks for it and uses this table", () => {
    expect(existsSync("src/proxy.ts")).toBe(true);
  });
});

describe("intended access of each route", () => {
  // Stated independently of the table, so a change of class is a deliberate edit in two places.
  const intended = {
    public: ["", "sign-in", "sign-up", "verify-email", "forgot-password", "reset-password", "invite", "design-system"],
    authenticated: ["organizations", "account"],
    unproxied: ["api"],
  };

  it.each(Object.entries(intended))("%s routes", (access, names) => {
    for (const name of names) expect(TOP_LEVEL_ROUTES[name as keyof typeof TOP_LEVEL_ROUTES], `/${name}`).toBe(access);
  });

  it("no route is left out of that statement", () => {
    expect(Object.keys(TOP_LEVEL_ROUTES).sort()).toEqual(Object.values(intended).flat().sort());
  });

  it("no route that shows private data is public", () => {
    for (const name of ["organizations", "account"]) {
      expect(classifyPath(`/${name}`).access).not.toBe("public");
      expect(classifyPath(`/${name}/anything/below`).access).not.toBe("public");
    }
  });
});

describe("classifyPath", () => {
  it("classifies a route and everything beneath it by the first segment", () => {
    expect(classifyPath("/")).toEqual({ access: "public" });
    expect(classifyPath("/sign-in")).toEqual({ access: "public" });
    expect(classifyPath("/invite")).toEqual({ access: "public" });
    expect(classifyPath("/sign-in/extra")).toEqual({ access: "public" });
    expect(classifyPath("/organizations")).toEqual({ access: "authenticated" });
    expect(classifyPath("/organizations/new")).toEqual({ access: "authenticated" });
    expect(classifyPath("/account")).toEqual({ access: "authenticated" });
    expect(classifyPath("/api/health")).toEqual({ access: "unproxied" });
  });

  it("treats every other path as an organization address", () => {
    expect(classifyPath("/acme")).toEqual({ access: "tenant", slug: "acme", rest: [] });
    expect(classifyPath("/acme/members")).toEqual({ access: "tenant", slug: "acme", rest: ["members"] });
    expect(classifyPath("/acme/settings/deep/er")).toEqual({ access: "tenant", slug: "acme", rest: ["settings", "deep", "er"] });
  });

  it("passes on the segments after the slug, decoded, so the resource they name can be checked", () => {
    expect(classifyPath("/acme/projects/123/tasks/456")).toEqual({
      access: "tenant",
      slug: "acme",
      rest: ["projects", "123", "tasks", "456"],
    });
    // Trailing and doubled slashes do not shift the segments.
    expect(classifyPath("/acme/projects/123/")).toMatchObject({ rest: ["projects", "123"] });
    expect(classifyPath("/acme//projects//123")).toMatchObject({ slug: "acme", rest: ["projects", "123"] });
    // An encoded segment is compared as what it decodes to, not as a way round the check.
    expect(classifyPath("/acme/%70rojects/123")).toMatchObject({ rest: ["projects", "123"] });
    expect(classifyPath("/acme/projects/n%65w")).toMatchObject({ rest: ["projects", "new"] });
    // Malformed encoding anywhere in the path names nothing at all.
    expect(classifyPath("/acme/projects/%E0%A4%A")).toEqual({ access: "tenant", slug: "", rest: [] });
  });

  it("fails closed for anything unknown: never public, never merely authenticated", () => {
    const unknown = [
      "/dashboard",
      "/admin",
      "/Organizations", // case matters: this is not the organizations route
      "/ACCOUNT",
      "/sign-in%2F..",
      "/organizations%2Fnew",
      "/account.",
      "/.account",
      "/%61ccount", // "account", percent-encoded
      "/%E0%A4%A", // malformed encoding
      "//organizations",
      "/_next-data",
      "/constructor",
      "/__proto__",
      "/toString",
      "/hasOwnProperty",
    ];
    for (const path of unknown) {
      expect(classifyPath(path).access, path).toBe("tenant");
    }
  });

  it("a path that decodes to a route's name is still a tenant path, and no organization can have that name", () => {
    const disguised = classifyPath("/%61ccount");
    expect(disguised).toEqual({ access: "tenant", slug: "account", rest: [] });
    // The tenant gate refuses it: the name is reserved, so no such organization exists.
    expect(slugProblem("account")).toBe("slug_reserved");
  });

  it("malformed encoding yields a slug no organization can have", () => {
    expect(classifyPath("/%E0%A4%A")).toEqual({ access: "tenant", slug: "", rest: [] });
    expect(slugProblem("")).toBe("slug_invalid");
  });
});

describe("route names cannot be taken by an organization", () => {
  it("every top-level route name is a reserved slug", () => {
    for (const name of TOP_LEVEL_ROUTE_NAMES) {
      expect(RESERVED_SLUGS.has(name), name).toBe(true);
      expect(slugProblem(name), name).not.toBeNull();
    }
  });
});
