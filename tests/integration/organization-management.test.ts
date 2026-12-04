import { randomUUID } from "node:crypto";

import { afterAll, describe, expect, it } from "vitest";

import { db } from "@/server/db/client";
import {
  createOrganization,
  deleteOrganization,
  getMembershipCounts,
  getOrganizationSettings,
  listOrganizationsForUser,
  updateOrganizationSettings,
} from "@/server/organizations/organizations";
import { ROLES } from "@/server/rbac/roles";
import { loadTenantContext } from "@/server/tenant/context";

import {
  activityFor,
  addMember,
  contextFor,
  createOrg,
  createUser,
  expectDomainError,
  outcomes,
  seedOrganization,
  snapshot,
} from "./support/tenancy";

/** Stage 2: organization creation, listing, settings and deletion. */

afterAll(async () => {
  await db().$disconnect();
});

const freshSlug = () => `org-${randomUUID().replaceAll("-", "").slice(0, 12)}`;
const settings = { name: "Renamed Co", brandColor: "#4f46e5", currency: "EUR", timezone: "Europe/Berlin" };

describe("createOrganization", () => {
  it("creates the organization with its creator as the single active OWNER, and records it", async () => {
    const user = await createUser();
    const slug = freshSlug();

    const result = await createOrganization(user.id, { name: "  Acme Trading  ", slug });

    expect(result).toEqual({ slug });
    const organization = await db().organization.findUniqueOrThrow({ where: { slug } });
    expect(organization).toMatchObject({ name: "Acme Trading", currency: "USD", timezone: "UTC", deletedAt: null });
    const members = await db().organizationMember.findMany({ where: { organizationId: organization.id } });
    expect(members).toHaveLength(1);
    expect(members[0]).toMatchObject({ userId: user.id, role: "OWNER", status: "ACTIVE" });
    expect(await activityFor(organization.id)).toEqual([
      {
        action: "organization.created",
        actorMemberId: members[0]!.id,
        entityType: "organization",
        entityId: organization.id,
        metadata: { name: "Acme Trading", slug },
      },
    ]);
  });

  it("is atomic: if the owner membership cannot be created, no organization is left behind", async () => {
    const slug = freshSlug();

    // A user id that does not exist makes the membership insert fail.
    await expect(createOrganization(randomUUID(), { name: "Orphan", slug })).rejects.toThrow();

    expect(await db().organization.findUnique({ where: { slug } })).toBeNull();
    // The slug is still free, so the failure reserved nothing.
    const user = await createUser();
    await expect(createOrganization(user.id, { name: "Second try", slug })).resolves.toEqual({ slug });
  });

  it("no organization in the database is without an active owner", async () => {
    // After every test in this run so far, including the failed creations.
    // Live organizations only: that is the invariant the database enforces
    // (NX003). ownership-invariant.test.ts deliberately leaves deleted
    // organizations without owners to show they are exempt.
    const ownerless = await db().$queryRaw<{ slug: string }[]>`
      SELECT o.slug FROM organizations o
       WHERE o.deleted_at IS NULL
         AND NOT EXISTS (
         SELECT 1 FROM organization_members m
          WHERE m.organization_id = o.id AND m.role = 'OWNER' AND m.status = 'ACTIVE')
         AND o.slug LIKE 'org-%'`;
    expect(ownerless).toEqual([]);
  });

  it.each([
    ["a line break", "Acme\nBcc: victim@example.test"],
    ["a carriage return and line feed", "Acme\r\nSubject: Hello"],
    ["a NUL character", "Ac\u0000me"],
    ["a right-to-left override", "Acme\u202eLtd"],
    ["a directional isolate", "\u2066Acme\u2069"],
    ["one character", "A"],
    ["81 characters", "x".repeat(81)],
  ])("rejects a name with %s, on creation and when settings are saved, and stores nothing", async (_label, name) => {
    const user = await createUser();
    const slug = freshSlug();
    await expectDomainError(createOrganization(user.id, { name, slug }), "invalid", "invalid_input");
    expect(await db().organization.findUnique({ where: { slug } })).toBeNull();

    // The service is the boundary: the same name is refused there without the form in front of it.
    const org = await seedOrganization();
    const before = await db().organization.findUniqueOrThrow({ where: { id: org.id } });
    await expectDomainError(updateOrganizationSettings(org.contexts.OWNER, { ...settings, name }), "invalid", "invalid_input");
    expect(await db().organization.findUniqueOrThrow({ where: { id: org.id } })).toEqual(before);
  });

  it.each([
    ["uppercase", "Acme"],
    ["a space", "acme inc"],
    ["too short", "ab"],
    ["a double hyphen", "acme--inc"],
    ["a trailing hyphen", "acme-"],
    ["path traversal", "../etc"],
  ])("rejects a slug with %s", async (_label, slug) => {
    const user = await createUser();
    await expectDomainError(createOrganization(user.id, { name: "Acme", slug }), "invalid", "slug_invalid");
  });

  it.each(["account", "api", "sign-in", "organizations", "admin", "settings"])(
    "rejects the reserved slug %j",
    async (slug) => {
      const user = await createUser();
      await expectDomainError(createOrganization(user.id, { name: "Acme", slug }), "invalid", "slug_reserved");
      expect(await db().organization.findUnique({ where: { slug } })).toBeNull();
    },
  );

  it.each(["", " ", "A", "x".repeat(81)])("rejects the name %j", async (name) => {
    const user = await createUser();
    await expectDomainError(createOrganization(user.id, { name, slug: freshSlug() }), "invalid", "invalid_input");
  });

  it("rejects a slug that is already taken, without revealing anything about its owner", async () => {
    const existing = await createOrg(await createUser());
    const other = await createUser();

    await expectDomainError(
      createOrganization(other.id, { name: "Copycat", slug: existing.slug }),
      "conflict",
      "slug_taken",
    );
    expect(await listOrganizationsForUser(other.id)).toEqual([]);
  });

  it("a deleted organization keeps its slug", async () => {
    const owner = await createUser();
    const org = await createOrg(owner);
    await deleteOrganization(await contextFor(owner, org.slug), org.slug);

    await expectDomainError(
      createOrganization((await createUser()).id, { name: "Reuse", slug: org.slug }),
      "conflict",
      "slug_taken",
    );
  });

  it("when several people claim the same slug at once, exactly one gets it", async () => {
    const slug = freshSlug();
    const users = await Promise.all(Array.from({ length: 6 }, () => createUser()));

    const results = await outcomes(users.map((user) => createOrganization(user.id, { name: "Race", slug })));

    expect(results.filter((result) => result === "ok")).toHaveLength(1);
    expect(results.filter((result) => result === "slug_taken")).toHaveLength(5);
    const organization = await db().organization.findUniqueOrThrow({ where: { slug } });
    expect(await db().organizationMember.count({ where: { organizationId: organization.id } })).toBe(1);
  });
});

describe("listOrganizationsForUser", () => {
  it("lists active memberships of live organizations, with the role held in each", async () => {
    const user = await createUser();
    const owned = await createOrg(user, "Bravo");
    const joined = await createOrg(await createUser(), "Alpha");
    await addMember(joined.id, "MANAGER", "ACTIVE", user);

    expect(await listOrganizationsForUser(user.id)).toEqual([
      { slug: joined.slug, name: "Alpha", brandColor: null, role: "MANAGER" },
      { slug: owned.slug, name: "Bravo", brandColor: null, role: "OWNER" },
    ]);
  });

  it("omits organizations where the user is suspended or removed, and deleted ones", async () => {
    const user = await createUser();
    const suspendedIn = await createOrg(await createUser());
    const removedFrom = await createOrg(await createUser());
    const deleted = await createOrg(user);
    await addMember(suspendedIn.id, "EMPLOYEE", "SUSPENDED", user);
    await addMember(removedFrom.id, "EMPLOYEE", "REMOVED", user);
    await db().organization.update({ where: { id: deleted.id }, data: { deletedAt: new Date() } });

    expect(await listOrganizationsForUser(user.id)).toEqual([]);
  });

  it("never includes another user's organizations", async () => {
    const a = await createUser();
    const b = await createUser();
    await createOrg(a);
    const orgB = await createOrg(b);

    expect((await listOrganizationsForUser(b.id)).map((org) => org.slug)).toEqual([orgB.slug]);
  });
});

describe("organization settings", () => {
  it("every member can read the settings", async () => {
    const org = await seedOrganization();
    for (const role of ROLES) {
      expect(await getOrganizationSettings(org.contexts[role]), role).toMatchObject({
        slug: org.slug,
        currency: "USD",
      });
    }
  });

  it.each(["OWNER", "ADMIN"] as const)("%s can update them, and the change is audited by field name", async (role) => {
    const org = await seedOrganization();

    await updateOrganizationSettings(org.contexts[role], settings);

    expect(await getOrganizationSettings(org.contexts.EMPLOYEE)).toMatchObject(settings);
    const [entry] = (await activityFor(org.id)).slice(-1);
    expect(entry).toMatchObject({
      action: "organization.updated",
      actorMemberId: org.contexts[role].membership.id,
      metadata: { fields: ["name", "brandColor", "currency", "timezone"] },
    });
    // Values are not written to the audit trail, only which fields changed.
    expect(JSON.stringify(entry!.metadata)).not.toContain("Renamed");
  });

  it.each(["MANAGER", "EMPLOYEE"] as const)("%s cannot update them, and nothing changes", async (role) => {
    const org = await seedOrganization();
    const before = await snapshot(org.id);

    await expectDomainError(updateOrganizationSettings(org.contexts[role], settings), "forbidden", "insufficient_role");

    expect(await snapshot(org.id)).toEqual(before);
  });

  it("an update that changes nothing writes no audit entry", async () => {
    const org = await seedOrganization();
    await updateOrganizationSettings(org.contexts.OWNER, settings);
    const before = await snapshot(org.id);

    await updateOrganizationSettings(org.contexts.OWNER, settings);

    expect(await snapshot(org.id)).toEqual(before);
  });

  it("uses the role in the database now, not the role in the context", async () => {
    const org = await seedOrganization();
    const staleAdmin = org.contexts.ADMIN; // loaded while still an admin
    await db().organizationMember.update({
      where: { id: org.members.admin.memberId },
      data: { role: "EMPLOYEE" },
    });
    const before = await snapshot(org.id);

    await expectDomainError(updateOrganizationSettings(staleAdmin, settings), "forbidden", "insufficient_role");

    expect(await snapshot(org.id)).toEqual(before);
  });

  it.each(["SUSPENDED", "REMOVED"] as const)(
    "a member who has been %s since their context was loaded can no longer change anything",
    async (status) => {
      const org = await seedOrganization();
      const stale = org.contexts.ADMIN;
      await db().organizationMember.update({ where: { id: org.members.admin.memberId }, data: { status } });
      const before = await snapshot(org.id);

      await expectDomainError(updateOrganizationSettings(stale, settings), "not_found", "organization_not_found");

      expect(await snapshot(org.id)).toEqual(before);
    },
  );

  it("the database still rejects an invalid colour or currency if validation is bypassed", async () => {
    const org = await seedOrganization();

    await expect(
      updateOrganizationSettings(org.contexts.OWNER, { ...settings, brandColor: "red" }),
    ).rejects.toThrow();
    await expect(
      updateOrganizationSettings(org.contexts.OWNER, { ...settings, currency: "eur" }),
    ).rejects.toThrow();
    expect((await getOrganizationSettings(org.contexts.OWNER)).currency).toBe("USD");
  });
});

describe("getMembershipCounts", () => {
  it("counts active members by role from the membership table", async () => {
    const org = await seedOrganization();
    await addMember(org.id, "EMPLOYEE");
    await addMember(org.id, "EMPLOYEE");

    const counts = await getMembershipCounts(org.contexts.OWNER);

    expect(counts.active).toBe(6);
    expect(counts.byRole).toEqual({ OWNER: 1, ADMIN: 1, MANAGER: 1, EMPLOYEE: 3 });
    expect(counts.byStatus).toEqual({ ACTIVE: 6, SUSPENDED: 1, REMOVED: 1 });
  });

  it("does not tell managers and employees about suspended or removed members", async () => {
    const org = await seedOrganization();
    for (const role of ["MANAGER", "EMPLOYEE"] as const) {
      const counts = await getMembershipCounts(org.contexts[role]);
      expect(counts.byStatus, role).toBeNull();
      expect(counts.active, role).toBe(4);
    }
  });
});

describe("deleteOrganization", () => {
  it.each(["ADMIN", "MANAGER", "EMPLOYEE"] as const)("%s cannot delete the organization", async (role) => {
    const org = await seedOrganization();
    const before = await snapshot(org.id);

    await expectDomainError(deleteOrganization(org.contexts[role], org.slug), "forbidden", "insufficient_role");

    expect(await snapshot(org.id)).toEqual(before);
  });

  it("requires the slug to be typed exactly", async () => {
    const org = await seedOrganization();
    for (const confirmation of ["", "yes", org.slug.toUpperCase(), `${org.slug} `, "delete"]) {
      await expectDomainError(
        deleteOrganization(org.contexts.OWNER, confirmation),
        "conflict",
        "confirmation_mismatch",
      );
    }
    expect((await snapshot(org.id)).organization.deletedAt).toBeNull();
  });

  it("makes the organization unreachable for everyone at once, without removing any data", async () => {
    const org = await seedOrganization();
    const before = await snapshot(org.id);

    await deleteOrganization(org.contexts.OWNER, org.slug);

    // Unreachable: no context for anyone, absent from every list.
    for (const member of [org.members.owner, org.members.admin, org.members.manager, org.members.employee]) {
      expect(await loadTenantContext(member.id, org.slug)).toBeNull();
      expect(await listOrganizationsForUser(member.id)).toEqual([]);
    }
    // Intact: every membership row is as it was, and the trail gained an entry.
    const after = await snapshot(org.id);
    expect(after.members).toEqual(before.members);
    expect(after.organization.deletedAt).toBeInstanceOf(Date);
    expect(after.activity).toBe(before.activity + 1);
    expect((await activityFor(org.id)).at(-1)).toMatchObject({
      action: "organization.deleted",
      actorMemberId: org.members.owner.memberId,
    });
  });

  it("contexts loaded before the deletion stop working", async () => {
    const org = await seedOrganization();
    const staleAdmin = org.contexts.ADMIN;
    await deleteOrganization(org.contexts.OWNER, org.slug);

    await expectDomainError(updateOrganizationSettings(staleAdmin, settings), "not_found", "organization_not_found");
    await expectDomainError(deleteOrganization(org.contexts.OWNER, org.slug), "not_found", "organization_not_found");
  });

  it("the rows cannot be hard-deleted even by direct SQL while members exist", async () => {
    const org = await seedOrganization();
    await deleteOrganization(org.contexts.OWNER, org.slug);

    await expect(db().$executeRaw`DELETE FROM organizations WHERE id = ${org.id}::uuid`).rejects.toThrow();
    expect(await db().organization.findUnique({ where: { id: org.id } })).not.toBeNull();
  });
});
