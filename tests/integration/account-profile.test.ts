import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { PrismaClient } from "@/generated/prisma/client";
import { DISABLED_PATHS, RATE_LIMIT_RULES } from "@/server/auth/options";

import { createTestAuth, createTestPrisma, registerVerifiedUser, STRONG_PASSWORD, type TestAuth, uniqueEmail } from "./support/auth-harness";

/**
 * The account profile, against a real database and through the real HTTP
 * handler: what a signed-in person can change about themselves (their display
 * name), and everything that endpoint must refuse however it is called.
 */

let prisma: PrismaClient;
let harness: TestAuth;

beforeAll(() => {
  prisma = createTestPrisma();
  harness = createTestAuth(prisma);
});
afterAll(async () => {
  await prisma.$disconnect();
});

const userOf = (email: string) =>
  prisma.user.findUniqueOrThrow({ where: { email }, select: { id: true, name: true, email: true, emailVerified: true, image: true, updatedAt: true } });

describe("changing one's display name", () => {
  it("changes the name of the signed-in person, tidied, and nothing else about them", async () => {
    const { client, email } = await registerVerifiedUser(harness, { name: "Before Name" });
    const before = await userOf(email);

    const response = await client.post("/update-user", { name: "  Nicole   Nibeza " });
    expect(response.status).toBe(200);

    const after = await userOf(email);
    expect(after).toMatchObject({ id: before.id, name: "Nicole Nibeza", email, emailVerified: true, image: null });
    // The session reports the new name at once: there is no cached copy to go stale.
    const session = await client.get("/get-session");
    expect(session.body).toMatchObject({ user: { name: "Nicole Nibeza", email } });
  });

  it.each([
    ["an image address", { image: "https://tracker.example/pixel.png" }],
    ["an email address", { email: "attacker@example.test" }],
    ["a verification flag", { emailVerified: false }],
    ["an id", { id: "00000000-0000-7000-8000-000000000000" }],
    ["a role", { role: "admin" }],
    ["a creation date", { createdAt: "2000-01-01T00:00:00.000Z" }],
    ["an empty image", { image: null }],
  ])("accepts a name and nothing else: a request that also carries %s is refused whole", async (_label, extra) => {
    const { client, email } = await registerVerifiedUser(harness, { name: "Original" });
    const before = await userOf(email);

    // Even with a perfectly good name beside it, nothing is changed.
    const response = await client.post("/update-user", { name: "Renamed", ...extra });
    expect(response.status).toBe(400);
    expect(await userOf(email)).toEqual(before);
    expect(before).toMatchObject({ name: "Original", image: null, emailVerified: true });

    // And the extra field on its own is not a profile update at all.
    expect((await client.post("/update-user", extra)).status).toBe(400);
    expect(await userOf(email)).toEqual(before);
    expect(await prisma.user.count({ where: { email: "attacker@example.test" } })).toBe(0);
  });

  it("refuses a body that is not an object of fields", async () => {
    const { client, email } = await registerVerifiedUser(harness, { name: "Original" });
    for (const body of [[{ name: "Renamed" }], "Renamed", {}]) {
      expect((await client.post("/update-user", body)).status, JSON.stringify(body)).toBe(400);
    }
    expect((await userOf(email)).name).toBe("Original");
  });

  it.each([
    ["an empty name", ""],
    ["only spaces", "    "],
    ["101 characters", "x".repeat(101)],
    ["a line break", "Two\nLines"],
    ["a NUL character", "Nu\u0000l"],
    ["only zero-width characters", "\u200b\u200b\u200b"],
    ["only a zero-width joiner and a word joiner", "\u200d\u2060"],
    ["only punctuation", "..."],
    ["a right-to-left override", "Nicole\u202e nimdA"],
    ["a left-to-right mark", "\u200eNicole"],
    ["an Arabic letter mark", "Nicole\u061c"],
    ["a directional isolate", "\u2066Nicole\u2069"],
    ["a number", 42],
    ["null", null],
    ["an object", { first: "Nicole" }],
  ])("refuses %s and leaves the name as it was", async (_label, name) => {
    const { client, email } = await registerVerifiedUser(harness, { name: "Unchanged" });
    const response = await client.post("/update-user", { name });
    expect(response.status).toBe(400);
    expect((await userOf(email)).name).toBe("Unchanged");
    // The refusal says nothing about the database or the library.
    expect(response.raw).not.toMatch(/prisma|stack|at .*\.ts|users/i);
  });

  it("is only ever about the caller: there is no way to name another account", async () => {
    const anna = await registerVerifiedUser(harness, { name: "Anna" });
    const boris = await registerVerifiedUser(harness, { name: "Boris" });
    const borisId = (await userOf(boris.email)).id;

    // Anna names Boris's account in the request. It is refused, and nobody is renamed.
    for (const target of [{ id: borisId }, { userId: borisId }, { email: boris.email }]) {
      expect((await anna.client.post("/update-user", { name: "Hijacked", ...target })).status).toBe(400);
    }
    expect((await userOf(anna.email)).name).toBe("Anna");
    expect(await userOf(boris.email)).toMatchObject({ id: borisId, name: "Boris", email: boris.email });

    // A plain rename reaches the caller's own account and no other.
    expect((await anna.client.post("/update-user", { name: "Anna Renamed" })).status).toBe(200);
    expect((await userOf(anna.email)).name).toBe("Anna Renamed");
    expect((await userOf(boris.email)).name).toBe("Boris");
  });

  it("needs a session, and a request from this site", async () => {
    const { client, email } = await registerVerifiedUser(harness, { name: "Signed In" });

    const anonymous = await harness.client().post("/update-user", { name: "Nobody" });
    expect(anonymous.status).toBe(401);

    // The victim's browser, sent here by another site: the cookie is there, the origin is not ours.
    const crossSite = await client.post("/update-user", { name: "Forged" }, { origin: "https://evil.example" });
    expect(crossSite.status).toBe(403);
    expect((await userOf(email)).name).toBe("Signed In");

    // Signed out, the same client can no longer change anything.
    await client.post("/sign-out");
    expect((await client.post("/update-user", { name: "After Sign Out" })).status).toBe(401);
    expect((await userOf(email)).name).toBe("Signed In");
  });

  it("is rate limited per client address", async () => {
    const limited = createTestAuth(prisma, { rateLimit: { enabled: true } });
    const { client, email } = await registerVerifiedUser(limited, { name: "Start" });
    // Ten renames in ten minutes is far more than anyone needs and far fewer than abuse wants.
    expect(RATE_LIMIT_RULES["/update-user"]).toEqual({ window: 600, max: 10 });
    const { max } = RATE_LIMIT_RULES["/update-user"];

    const statuses: number[] = [];
    for (let attempt = 0; attempt < max + 2; attempt += 1) statuses.push((await client.post("/update-user", { name: `Name ${attempt}` })).status);
    expect(statuses.slice(0, max).every((status) => status === 200)).toBe(true);
    expect(statuses.slice(max)).toEqual([429, 429]);
    expect((await userOf(email)).name).toBe(`Name ${max - 1}`);
  });
});

describe("the name given at sign-up", () => {
  const signUp = (body: Record<string, unknown>) => harness.client().post("/sign-up/email", { password: STRONG_PASSWORD, ...body });

  it.each([
    ["only zero-width characters", "\u200b\u200b"],
    ["a right-to-left override", "Nicole\u202e nimdA"],
    ["a directional isolate", "\u2067Nicole"],
    ["a line break", "Two\nLines"],
    ["101 characters", "x".repeat(101)],
    ["only spaces", "   "],
    ["a number instead of text", 7],
  ])("a registration sent straight to the endpoint with %s is refused and creates nothing", async (_label, name) => {
    const email = uniqueEmail();
    const response = await signUp({ name, email });
    expect(response.status).toBe(400);
    expect(response.raw).not.toMatch(/prisma|stack|at .*\.ts|users/i);
    expect(await prisma.user.count({ where: { email } })).toBe(0);
  });

  it("the refusal is the same whether or not the address is already registered", async () => {
    const existing = await registerVerifiedUser(harness, { name: "Already Here" });
    const known = await signUp({ name: "\u200b", email: existing.email });
    const unknown = await signUp({ name: "\u200b", email: uniqueEmail() });
    expect(known.status).toBe(400);
    expect({ status: known.status, raw: known.raw }).toEqual({ status: unknown.status, raw: unknown.raw });
    expect((await userOf(existing.email)).name).toBe("Already Here");
  });

  it("a name is stored tidied, and a picture address is not accepted", async () => {
    const email = uniqueEmail();
    expect((await signUp({ name: "  Nicole   Nibeza ", email })).status).toBe(200);
    expect(await userOf(email)).toMatchObject({ name: "Nicole Nibeza", image: null, emailVerified: false });

    const withImage = uniqueEmail();
    for (const image of ["https://tracker.example/pixel.png", null, ""]) {
      expect((await signUp({ name: "Nicole", email: withImage, image })).status, JSON.stringify(image)).toBe(400);
    }
    expect(await prisma.user.count({ where: { email: withImage } })).toBe(0);
  });
});

describe("account operations NEXUS does not offer", () => {
  it("changing the sign-in address and deleting the account are not reachable at all", async () => {
    expect([...DISABLED_PATHS]).toEqual(["/verify-email", "/change-email", "/delete-user"]);
    const { client, email } = await registerVerifiedUser(harness, { name: "Stays Put" });
    const before = await userOf(email);

    for (const [path, body] of [
      ["/change-email", { newEmail: "attacker@example.test" }],
      ["/change-email", { newEmail: "attacker@example.test", callbackURL: "/" }],
      ["/delete-user", {}],
      ["/delete-user", { password: "correct horse battery staple" }],
    ] as const) {
      const response = await client.post(path, body);
      expect(response.status, path).toBe(404);
    }
    expect(await userOf(email)).toEqual(before);
    expect(await prisma.user.count({ where: { email: "attacker@example.test" } })).toBe(0);
    // Still signed in, still the same account.
    expect((await client.get("/get-session")).body).toMatchObject({ user: { email } });
  });
});
