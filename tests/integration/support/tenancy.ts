import { randomUUID } from "node:crypto";

import { expect } from "vitest";

import { db } from "@/server/db/client";
import { DomainError, type DomainErrorKind, type DomainErrorReason } from "@/server/errors";
import { createOrganization } from "@/server/organizations/organizations";
import type { MemberStatus, Role } from "@/server/rbac/roles";
import { loadTenantContext, type TenantContext } from "@/server/tenant/context";

/**
 * Fixtures for tenancy tests. They use the application's own database handle
 * (pointed at the test database by setup-env.ts) and its real services, so a
 * test exercises exactly the code a request would.
 */
const unique = () => randomUUID().replaceAll("-", "").slice(0, 12);

export interface TestUser {
  id: string;
  email: string;
  name: string;
}

export interface TestMember extends TestUser {
  memberId: string;
}

export async function createUser(name = "Test User"): Promise<TestUser> {
  return db().user.create({
    data: { name, email: `user-${unique()}@example.test`, emailVerified: true },
    select: { id: true, email: true, name: true },
  });
}

/** Creates an organization through the real service; `owner` becomes its OWNER. */
export async function createOrg(owner: TestUser, name = "Test Org") {
  const { slug } = await createOrganization(owner.id, { name, slug: `t-${unique()}` });
  const organization = await db().organization.findUniqueOrThrow({ where: { slug }, select: { id: true } });
  const membership = await db().organizationMember.findFirstOrThrow({
    where: { organizationId: organization.id, userId: owner.id },
    select: { id: true },
  });
  return { id: organization.id, slug, owner: { ...owner, memberId: membership.id } satisfies TestMember };
}

/** Adds a new user to an organization directly (invitations come later). */
export async function addMember(
  organizationId: string,
  role: Role,
  status: MemberStatus = "ACTIVE",
  user?: TestUser,
): Promise<TestMember> {
  const account = user ?? (await createUser(`${role} ${status}`));
  const membership = await db().organizationMember.create({
    data: {
      organizationId,
      userId: account.id,
      role,
      status,
      removedAt: status === "REMOVED" ? new Date() : null,
    },
    select: { id: true },
  });
  return { ...account, memberId: membership.id };
}

/** A verified context, loaded the way a request loads it. */
export async function contextFor(user: { id: string }, slug: string): Promise<TenantContext> {
  const context = await loadTenantContext(user.id, slug);
  if (!context) throw new Error(`No active membership for user ${user.id} in ${slug}`);
  return context;
}

/** An organization with one member of every role, plus inactive ones. */
export async function seedOrganization() {
  const org = await createOrg(await createUser("Owner"));
  const [admin, manager, employee, suspended, removed] = await Promise.all([
    addMember(org.id, "ADMIN"),
    addMember(org.id, "MANAGER"),
    addMember(org.id, "EMPLOYEE"),
    addMember(org.id, "EMPLOYEE", "SUSPENDED"),
    addMember(org.id, "EMPLOYEE", "REMOVED"),
  ]);
  const members = { owner: org.owner, admin, manager, employee, suspended, removed };
  const [owner, adminCtx, managerCtx, employeeCtx] = await Promise.all([
    contextFor(org.owner, org.slug),
    contextFor(admin, org.slug),
    contextFor(manager, org.slug),
    contextFor(employee, org.slug),
  ]);
  return {
    id: org.id,
    slug: org.slug,
    members,
    contexts: { OWNER: owner, ADMIN: adminCtx, MANAGER: managerCtx, EMPLOYEE: employeeCtx },
  };
}

export type SeededOrganization = Awaited<ReturnType<typeof seedOrganization>>;

/**
 * Everything about an organization that a tenant-scoped operation could
 * change. Comparing two snapshots proves that an attempt changed nothing.
 */
export async function snapshot(organizationId: string) {
  const [organization, members, activity] = await Promise.all([
    db().organization.findUniqueOrThrow({
      where: { id: organizationId },
      select: { name: true, slug: true, brandColor: true, currency: true, timezone: true, deletedAt: true },
    }),
    db().organizationMember.findMany({
      where: { organizationId },
      select: { id: true, userId: true, role: true, status: true, removedAt: true },
      orderBy: { id: "asc" },
    }),
    db().activityLog.count({ where: { organizationId } }),
  ]);
  return { organization, members, activity };
}

export async function memberState(memberId: string) {
  return db().organizationMember.findUniqueOrThrow({
    where: { id: memberId },
    select: { role: true, status: true },
  });
}

export function activeOwnerCount(organizationId: string): Promise<number> {
  return db().organizationMember.count({
    where: { organizationId, role: "OWNER", status: "ACTIVE" },
  });
}

export async function activityFor(organizationId: string) {
  return db().activityLog.findMany({
    where: { organizationId },
    select: { action: true, actorMemberId: true, entityType: true, entityId: true, metadata: true },
    orderBy: { createdAt: "asc" },
  });
}

/** Asserts a promise rejects with a specific DomainError. */
export async function expectDomainError(
  promise: Promise<unknown>,
  kind: DomainErrorKind,
  reason: DomainErrorReason,
): Promise<void> {
  let caught: unknown;
  try {
    await promise;
  } catch (error) {
    caught = error;
  }
  expect(caught, `expected ${kind}/${reason}, but the operation succeeded`).toBeInstanceOf(DomainError);
  expect({ kind: (caught as DomainError).kind, reason: (caught as DomainError).reason }).toEqual({
    kind,
    reason,
  });
}

/** Settles a batch and reports which succeeded and why the others failed. */
export async function outcomes(operations: Promise<unknown>[]) {
  const settled = await Promise.allSettled(operations);
  return settled.map((result) =>
    result.status === "fulfilled"
      ? "ok"
      : result.reason instanceof DomainError
        ? result.reason.reason
        : `UNEXPECTED: ${String(result.reason).slice(0, 200)}`,
  );
}
