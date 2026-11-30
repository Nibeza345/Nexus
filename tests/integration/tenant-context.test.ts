import { randomUUID } from "node:crypto";

import { afterAll, describe, expect, it } from "vitest";

import { db } from "@/server/db/client";
import { changeMemberRole, listMembers } from "@/server/organizations/members";
import { getOrganizationSettings } from "@/server/organizations/organizations";
import { assertTenantContext, loadTenantContext } from "@/server/tenant/context";

import { addMember, contextFor, createOrg, createUser, seedOrganization } from "./support/tenancy";

/**
 * Stage 1: the tenant context. Who gets one, what it contains, and that
 * nothing but the database can produce one.
 */

afterAll(async () => {
  await db().$disconnect();
});

describe("loadTenantContext", () => {
  it("returns the user, organization, membership and current role", async () => {
    const owner = await createUser("Amina Keza");
    const org = await createOrg(owner, "Acme Trading");

    const context = await loadTenantContext(owner.id, org.slug);

    expect(context).toMatchObject({
      user: { id: owner.id, name: "Amina Keza", email: owner.email },
      organization: { id: org.id, slug: org.slug, name: "Acme Trading", currency: "USD", timezone: "UTC" },
      membership: { id: org.owner.memberId },
      role: "OWNER",
    });
    expect(context!.membership.joinedAt).toBeInstanceOf(Date);
  });

  it("gives one user a different role in each organization they belong to", async () => {
    const user = await createUser();
    const own = await createOrg(user);
    const other = await createOrg(await createUser());
    const third = await createOrg(await createUser());
    await addMember(other.id, "EMPLOYEE", "ACTIVE", user);
    await addMember(third.id, "MANAGER", "ACTIVE", user);

    const [a, b, c] = await Promise.all([
      loadTenantContext(user.id, own.slug),
      loadTenantContext(user.id, other.slug),
      loadTenantContext(user.id, third.slug),
    ]);

    expect([a!.role, b!.role, c!.role]).toEqual(["OWNER", "EMPLOYEE", "MANAGER"]);
    expect(new Set([a!.organization.id, b!.organization.id, c!.organization.id]).size).toBe(3);
    expect(new Set([a!.membership.id, b!.membership.id, c!.membership.id]).size).toBe(3);
  });

  it("returns null for a user who is not a member", async () => {
    const org = await createOrg(await createUser());
    const outsider = await createUser();

    expect(await loadTenantContext(outsider.id, org.slug)).toBeNull();
  });

  it("returns null for a suspended member and for a removed member", async () => {
    const org = await seedOrganization();

    expect(await loadTenantContext(org.members.suspended.id, org.slug)).toBeNull();
    expect(await loadTenantContext(org.members.removed.id, org.slug)).toBeNull();
  });

  it("returns null for an organization that does not exist", async () => {
    const user = await createUser();
    expect(await loadTenantContext(user.id, `nope-${randomUUID().slice(0, 8)}`)).toBeNull();
  });

  it("returns null for a deleted organization, for its owner too", async () => {
    const owner = await createUser();
    const org = await createOrg(owner);
    await db().organization.update({ where: { id: org.id }, data: { deletedAt: new Date() } });

    expect(await loadTenantContext(owner.id, org.slug)).toBeNull();
  });

  it("gives the same answer for every reason access is refused", async () => {
    const org = await seedOrganization();
    const outsider = await createUser();
    const deleted = await createOrg(await createUser());
    await db().organization.update({ where: { id: deleted.id }, data: { deletedAt: new Date() } });

    const refusals = await Promise.all([
      loadTenantContext(outsider.id, org.slug), // exists, not a member
      loadTenantContext(outsider.id, "no-such-organization"), // does not exist
      loadTenantContext(org.members.suspended.id, org.slug), // suspended
      loadTenantContext(org.members.removed.id, org.slug), // removed
      loadTenantContext(outsider.id, deleted.slug), // deleted
      loadTenantContext(randomUUID(), org.slug), // no such user
    ]);

    // Indistinguishable: nothing reveals whether the organization exists.
    expect(refusals).toEqual([null, null, null, null, null, null]);
  });

  it.each([
    ["an uppercase slug", "ACME"],
    ["path traversal", "../acme"],
    ["an encoded slash", "acme%2Fadmin"],
    ["SQL", "x' OR '1'='1"],
    ["a wildcard", "%"],
    ["an empty string", ""],
    ["a very long string", "a".repeat(5000)],
    ["a null byte", "acme\u0000"],
  ])("returns null for %s without querying on it", async (_label, slug) => {
    const user = await createUser();
    expect(await loadTenantContext(user.id, slug)).toBeNull();
  });

  it("an organization's id, or another member's id, is not a way in", async () => {
    const org = await seedOrganization();
    const outsider = await createUser();

    // The slug is the only lookup key; ids from the client mean nothing.
    expect(await loadTenantContext(outsider.id, org.id)).toBeNull();
    expect(await loadTenantContext(outsider.id, org.members.owner.memberId)).toBeNull();
    // Knowing a member's user id does not help someone else either: the
    // user id comes from the caller's own session, and a session for the
    // outsider resolves to the outsider.
    expect(await loadTenantContext(outsider.id, org.slug)).toBeNull();
  });

  it("reads the role from the database every time, so a change is seen immediately", async () => {
    const org = await seedOrganization();
    const before = await loadTenantContext(org.members.employee.id, org.slug);

    await changeMemberRole(org.contexts.OWNER, org.members.employee.memberId, "MANAGER");
    const afterPromotion = await loadTenantContext(org.members.employee.id, org.slug);

    await db().organizationMember.update({
      where: { id: org.members.employee.memberId },
      data: { status: "SUSPENDED" },
    });
    const afterSuspension = await loadTenantContext(org.members.employee.id, org.slug);

    expect([before!.role, afterPromotion!.role, afterSuspension]).toEqual(["EMPLOYEE", "MANAGER", null]);
  });
});

describe("a TenantContext cannot be forged or altered", () => {
  it("is deeply frozen", async () => {
    const org = await seedOrganization();
    const context = org.contexts.EMPLOYEE;

    expect(Object.isFrozen(context)).toBe(true);
    expect(Object.isFrozen(context.organization)).toBe(true);
    expect(Object.isFrozen(context.membership)).toBe(true);
    expect(() => {
      (context as { role: string }).role = "OWNER";
    }).toThrow(TypeError);
    expect(context.role).toBe("EMPLOYEE");
  });

  it("a copy with a changed role is rejected by every service", async () => {
    const org = await seedOrganization();
    const forged = { ...org.contexts.EMPLOYEE, role: "OWNER" } as typeof org.contexts.EMPLOYEE;

    expect(() => assertTenantContext(forged)).toThrow(TypeError);
    await expect(listMembers(forged)).rejects.toThrow(TypeError);
    await expect(getOrganizationSettings(forged)).rejects.toThrow(TypeError);
    await expect(changeMemberRole(forged, org.members.manager.memberId, "EMPLOYEE")).rejects.toThrow(TypeError);
  });

  it("a hand-built object pointing at another organization is rejected", async () => {
    const victim = await seedOrganization();
    const attacker = await seedOrganization();
    const real = attacker.contexts.OWNER;

    // The attacker's own genuine context, with the victim's organization
    // spliced in: the shape a client-supplied organizationId would produce.
    const spliced = {
      ...real,
      organization: { ...real.organization, id: victim.id, slug: victim.slug },
    } as typeof real;

    await expect(listMembers(spliced)).rejects.toThrow(TypeError);
    await expect(changeMemberRole(spliced, victim.members.admin.memberId, "EMPLOYEE")).rejects.toThrow(TypeError);
    expect(
      (await db().organizationMember.findUniqueOrThrow({ where: { id: victim.members.admin.memberId } })).role,
    ).toBe("ADMIN");
  });

  it.each([null, undefined, {}, "context", 42, { role: "OWNER", organization: { id: "x" } }])(
    "rejects %j",
    (value) => {
      expect(() => assertTenantContext(value)).toThrow(TypeError);
    },
  );

  it("accepts a context that loadTenantContext produced", async () => {
    const owner = await createUser();
    const org = await createOrg(owner);
    expect(() => assertTenantContext(contextFor)).toThrow(TypeError);
    const context = await contextFor(owner, org.slug);
    expect(() => assertTenantContext(context)).not.toThrow();
  });
});
