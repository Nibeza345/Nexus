import "server-only";

import { recordActivity } from "@/server/audit/activity";
import { db } from "@/server/db/client";
import { searchTerm } from "@/server/db/like";
import { conflict, forbidden, notFound } from "@/server/errors";
import { withOrganizationLock } from "@/server/organizations/transaction";
import { isUuid } from "@/server/projects/access";
import { can } from "@/server/rbac/permissions";
import type { Role } from "@/server/rbac/roles";
import { assertTenantContext, type TenantContext } from "@/server/tenant/context";

import { FINANCE_PAGE_SIZE, line, must, pageOf, paragraph } from "./shared";

/**
 * Clients: the people and companies an organization invoices.
 *
 * Owners, admins and managers can see them; owners and admins can change
 * them. A client is never deleted: it is archived, which hides it from
 * pickers and stops new invoices, and leaves every existing invoice as it
 * was (issued invoices carry their own copy of the client's details).
 *
 * Two clients may share a name or an email address: nothing here assumes
 * otherwise.
 */

export interface ClientInput {
  name: string;
  companyName: string | null;
  email: string | null;
  phone: string | null;
  billingAddress: string | null;
  notes: string | null;
}

export interface ClientListItem {
  id: string;
  name: string;
  companyName: string | null;
  email: string | null;
  archived: boolean;
  invoiceCount: number;
}

export interface ClientDetail extends ClientInput {
  id: string;
  archived: boolean;
  createdAt: Date;
  updatedAt: Date;
  invoiceCount: number;
  canManage: boolean;
}

export interface ClientPage {
  items: ClientListItem[];
  total: number;
  page: number;
  pageCount: number;
  pageSize: number;
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE = /^[0-9+()\-.\s]{3,40}$/;

function requireView(role: Role): void {
  if (!can(role, "finance:view")) throw forbidden("insufficient_role");
}

function normalise(input: ClientInput): ClientInput {
  const email = must(line(input.email, 254));
  const phone = must(line(input.phone, 40));
  if (email !== null && !EMAIL.test(email)) must(undefined);
  if (phone !== null && !PHONE.test(phone)) must(undefined);
  return {
    name: must(line(input.name, 120, true)),
    companyName: must(line(input.companyName, 160)),
    email,
    phone,
    billingAddress: must(paragraph(input.billingAddress, 1000)),
    notes: must(paragraph(input.notes, 2000)),
  };
}

export async function createClient(context: TenantContext, input: ClientInput): Promise<{ id: string }> {
  const data = normalise(input);
  return withOrganizationLock(context, async (tx, actor) => {
    if (!can(actor.role, "clients:manage")) throw forbidden("insufficient_role");
    const organizationId = context.organization.id;

    const client = await tx.client.create({
      data: { ...data, organizationId, createdByMemberId: actor.memberId },
      select: { id: true },
    });
    await recordActivity(tx, {
      organizationId,
      actorMemberId: actor.memberId,
      action: "client.created",
      entityType: "client",
      entityId: client.id,
      metadata: {},
    });
    return client;
  });
}

export async function updateClient(context: TenantContext, clientId: string, input: ClientInput): Promise<void> {
  const data = normalise(input);
  await withOrganizationLock(context, async (tx, actor) => {
    if (!can(actor.role, "clients:manage")) throw forbidden("insufficient_role");
    const organizationId = context.organization.id;
    if (!isUuid(clientId)) throw notFound("client_not_found");

    const current = await tx.client.findUnique({ where: { organizationId_id: { organizationId, id: clientId } } });
    if (!current) throw notFound("client_not_found");
    if (current.archivedAt !== null) throw conflict("client_archived");

    const fields = (Object.keys(data) as (keyof ClientInput)[]).filter((field) => data[field] !== current[field]);
    if (fields.length === 0) return;

    await tx.client.update({ where: { organizationId_id: { organizationId, id: current.id } }, data });
    await recordActivity(tx, {
      organizationId,
      actorMemberId: actor.memberId,
      action: "client.updated",
      entityType: "client",
      entityId: current.id,
      // Which fields changed, never their contents.
      metadata: { fields },
    });
  });
}

/** Archives or restores a client. Their invoices are untouched either way. */
export async function setClientArchived(context: TenantContext, clientId: string, archived: boolean): Promise<void> {
  await withOrganizationLock(context, async (tx, actor) => {
    if (!can(actor.role, "clients:manage")) throw forbidden("insufficient_role");
    const organizationId = context.organization.id;
    if (!isUuid(clientId)) throw notFound("client_not_found");

    const current = await tx.client.findUnique({
      where: { organizationId_id: { organizationId, id: clientId } },
      select: { id: true, archivedAt: true },
    });
    if (!current) throw notFound("client_not_found");
    if ((current.archivedAt !== null) === archived) throw conflict("no_change");

    await tx.client.update({
      where: { organizationId_id: { organizationId, id: current.id } },
      data: { archivedAt: archived ? new Date() : null },
    });
    await recordActivity(tx, {
      organizationId,
      actorMemberId: actor.memberId,
      action: archived ? "client.archived" : "client.restored",
      entityType: "client",
      entityId: current.id,
      metadata: {},
    });
  });
}

export async function listClients(
  context: TenantContext,
  filter: { search?: string; archived?: boolean; page?: number } = {},
): Promise<ClientPage> {
  assertTenantContext(context);
  requireView(context.role);
  const search = searchTerm(filter.search);
  const where = {
    organizationId: context.organization.id,
    archivedAt: filter.archived ? { not: null } : null,
    ...(search
      ? {
          OR: [
            { name: { contains: search, mode: "insensitive" as const } },
            { companyName: { contains: search, mode: "insensitive" as const } },
            { email: { contains: search, mode: "insensitive" as const } },
          ],
        }
      : {}),
  };

  const total = await db().client.count({ where });
  const { page, pageCount, skip } = pageOf(filter.page, total);
  const rows = await db().client.findMany({
    where,
    select: { id: true, name: true, companyName: true, email: true, archivedAt: true, _count: { select: { invoices: true } } },
    orderBy: [{ name: "asc" }, { id: "asc" }],
    skip,
    take: FINANCE_PAGE_SIZE,
  });

  return {
    items: rows.map((row) => ({
      id: row.id,
      name: row.name,
      companyName: row.companyName,
      email: row.email,
      archived: row.archivedAt !== null,
      invoiceCount: row._count.invoices,
    })),
    total,
    page,
    pageCount,
    pageSize: FINANCE_PAGE_SIZE,
  };
}

export async function getClient(context: TenantContext, clientId: string): Promise<ClientDetail> {
  assertTenantContext(context);
  requireView(context.role);
  if (!isUuid(clientId)) throw notFound("client_not_found");

  const row = await db().client.findUnique({
    where: { organizationId_id: { organizationId: context.organization.id, id: clientId } },
    include: { _count: { select: { invoices: true } } },
  });
  if (!row) throw notFound("client_not_found");

  return {
    id: row.id,
    name: row.name,
    companyName: row.companyName,
    email: row.email,
    phone: row.phone,
    billingAddress: row.billingAddress,
    notes: row.notes,
    archived: row.archivedAt !== null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    invoiceCount: row._count.invoices,
    canManage: can(context.role, "clients:manage"),
  };
}

/** Clients an invoice can be made out to: the ones that are not archived. */
export async function listClientOptions(context: TenantContext): Promise<{ id: string; name: string; companyName: string | null }[]> {
  assertTenantContext(context);
  requireView(context.role);
  return db().client.findMany({
    where: { organizationId: context.organization.id, archivedAt: null },
    select: { id: true, name: true, companyName: true },
    orderBy: [{ name: "asc" }, { id: "asc" }],
    take: 500,
  });
}

/** Whether `clientId` names a client the caller may see. For the proxy gate. */
export async function clientVisible(context: TenantContext, clientId: unknown): Promise<boolean> {
  assertTenantContext(context);
  if (!can(context.role, "finance:view") || !isUuid(clientId)) return false;
  const row = await db().client.findUnique({
    where: { organizationId_id: { organizationId: context.organization.id, id: clientId } },
    select: { id: true },
  });
  return row !== null;
}
