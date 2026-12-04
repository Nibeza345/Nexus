/**
 * Demo data for local development and screenshots: one organization with
 * people in all four roles, departments, projects, tasks, clients, invoices,
 * payments, expenses and the notifications those produce.
 *
 * Run with `npm run db:seed` (see prisma/seed-runner.mjs).
 *
 * - Everything except the user accounts and their memberships is created by
 *   calling the application's own services as the demo people, so every
 *   permission rule, database constraint, audit entry and notification is
 *   exactly what the product itself would produce. Nothing is written around
 *   the rules.
 * - It refuses to run when NODE_ENV is production.
 * - It is safe to run twice: once the demo is complete, a further run changes
 *   nothing and says so. A run that was interrupted is finished by the next
 *   one: every step looks for what it would create before creating it.
 * - Every address is on `nexus-demo.example`. The `.example` top-level domain
 *   is reserved (RFC 2606) and can never receive mail.
 */
import { db } from "@/server/db/client";
import { hashPassword } from "@/server/auth/password";
import { createDepartment } from "@/server/departments/departments";
import { updateEmployeeProfile } from "@/server/employees/employees";
import { createClient } from "@/server/finance/clients";
import {
  approveExpense,
  createCategory,
  createExpense,
  listCategories,
  markExpensePaid,
  rejectExpense,
  submitExpense,
} from "@/server/finance/expenses";
import { createInvoice, issueInvoice, recordPayment } from "@/server/finance/invoices";
import { createOrganization, updateOrganizationSettings } from "@/server/organizations/organizations";
import { addProjectMember, createProject } from "@/server/projects/projects";
import { createTask, setTaskStatus } from "@/server/projects/tasks";
import type { Role } from "@/server/rbac/roles";
import { loadTenantContext, type TenantContext } from "@/server/tenant/context";

export const DEMO_SLUG = "nexus-demo";
export const DEMO_DOMAIN = "nexus-demo.example";
/** Development only. Printed by the script and documented in docs/development.md. */
export const DEMO_PASSWORD = "nexus-demo-password";

const PEOPLE = [
  { key: "owner", name: "Amara Okafor", role: "OWNER", title: "Managing Director" },
  { key: "admin", name: "Daniel Reyes", role: "ADMIN", title: "Operations Lead" },
  { key: "manager", name: "Grace Lindqvist", role: "MANAGER", title: "Engineering Manager" },
  { key: "employee", name: "Samuel Tanaka", role: "EMPLOYEE", title: "Software Engineer" },
  { key: "lina", name: "Lina Haddad", role: "EMPLOYEE", title: "Product Designer" },
  { key: "tomas", name: "Tomas Novak", role: "EMPLOYEE", title: "Software Engineer" },
  { key: "priya", name: "Priya Raman", role: "MANAGER", title: "Finance Manager" },
] as const satisfies readonly { key: string; name: string; role: Role; title: string }[];

type PersonKey = (typeof PEOPLE)[number]["key"];

const emailOf = (key: PersonKey) => `${key}@${DEMO_DOMAIN}`;

/** A date `offset` days from today, as YYYY-MM-DD (UTC). */
function day(offset: number): string {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toISOString().slice(0, 10);
}

export interface SeedResult {
  created: boolean;
  slug: string;
  people: { name: string; role: Role; email: string }[];
}

/** The last thing the seed creates. Its presence means an earlier run finished. */
const LAST_STEP = "Conference ticket";

export async function seedDemo(): Promise<SeedResult> {
  if (process.env.NODE_ENV === "production") {
    throw new Error("Refusing to seed demo data: NODE_ENV is production.");
  }

  const people = PEOPLE.map((person) => ({ name: person.name, role: person.role as Role, email: emailOf(person.key) }));

  // Safe to run twice.
  const existing = await db().organization.findUnique({ where: { slug: DEMO_SLUG }, select: { id: true, deletedAt: true } });
  if (existing?.deletedAt) {
    throw new Error(`The demo organization "${DEMO_SLUG}" was deleted. Its address is never reused; use a fresh database.`);
  }
  if (existing && (await db().expense.count({ where: { organizationId: existing.id, title: LAST_STEP } })) > 0) {
    return { created: false, slug: DEMO_SLUG, people };
  }

  // --- People ---------------------------------------------------------------
  // Accounts as sign-up and email confirmation would leave them. A person who
  // already exists (from an interrupted earlier run) is reused, not duplicated.
  const passwordHash = await hashPassword(DEMO_PASSWORD);
  const users = {} as Record<PersonKey, { id: string }>;
  for (const person of PEOPLE) {
    const email = emailOf(person.key);
    const user = await db().user.upsert({
      where: { email },
      update: {},
      create: { name: person.name, email, emailVerified: true },
      select: { id: true },
    });
    await db().account.upsert({
      where: { providerId_accountId: { providerId: "credential", accountId: user.id } },
      update: {},
      create: { userId: user.id, providerId: "credential", accountId: user.id, password: passwordHash },
    });
    users[person.key] = user;
  }

  // --- Organization and memberships -------------------------------------------
  if (!existing) await createOrganization(users.owner.id, { name: "Northwind Studio", slug: DEMO_SLUG });
  const organization = await db().organization.findUniqueOrThrow({ where: { slug: DEMO_SLUG }, select: { id: true } });
  const organizationId = organization.id;
  const members = {} as Record<PersonKey, string>;
  for (const person of PEOPLE) {
    const membership =
      (await db().organizationMember.findFirst({ where: { organizationId, userId: users[person.key].id }, select: { id: true } })) ??
      (await db().organizationMember.create({
        data: { organizationId, userId: users[person.key].id, role: person.role, status: "ACTIVE" },
        select: { id: true },
      }));
    members[person.key] = membership.id;
  }

  const as = async (key: PersonKey): Promise<TenantContext> => {
    const context = await loadTenantContext(users[key].id, DEMO_SLUG);
    if (!context) throw new Error(`The demo person "${key}" has no active membership.`);
    return context;
  };
  const owner = await as("owner");
  const admin = await as("admin");
  const manager = await as("manager");
  const finance = await as("priya");
  const employee = await as("employee");
  const lina = await as("lina");
  const tomas = await as("tomas");

  if (!existing) {
    await updateOrganizationSettings(owner, { name: "Northwind Studio", brandColor: "#4f46e5", currency: "USD", timezone: "Europe/London" });
  }

  // --- Departments and profiles ---------------------------------------------------
  const department = async (name: string, description: string, managerMemberId: string | null) =>
    (await db().department.findFirst({ where: { organizationId, name }, select: { id: true } })) ??
    (await createDepartment(admin, { name, description, managerMemberId }));
  const engineering = await department("Engineering", "Builds and runs the products.", members.manager);
  const design = await department("Design", "Research, product and brand design.", null);
  const operations = await department("Operations", "Finance, people and the office.", members.admin);
  const departmentOf: Record<PersonKey, string | null> = {
    owner: null,
    admin: operations.id,
    manager: engineering.id,
    employee: engineering.id,
    lina: design.id,
    tomas: engineering.id,
    priya: operations.id,
  };
  for (const person of PEOPLE) {
    await updateEmployeeProfile(owner, members[person.key], { jobTitle: person.title, departmentId: departmentOf[person.key] });
  }

  // --- Projects and tasks -----------------------------------------------------------
  const project = async (creator: TenantContext, input: Parameters<typeof createProject>[1], team: PersonKey[]) => {
    const found =
      (await db().project.findFirst({ where: { organizationId, name: input.name }, select: { id: true } })) ??
      (await createProject(creator, input));
    for (const key of team) {
      const already = await db().projectMember.count({ where: { projectId: found.id, memberId: members[key] } });
      if (already === 0) await addProjectMember(creator, found.id, members[key]);
    }
    return found;
  };
  const website = await project(
    manager,
    {
      name: "Website relaunch",
      description: "New marketing site, with a faster checkout and a refreshed brand.",
      status: "ACTIVE",
      startDate: day(-40),
      dueDate: day(21),
      leadMemberId: members.manager,
    },
    ["employee", "lina", "tomas"],
  );
  const mobile = await project(
    manager,
    {
      name: "Mobile app",
      description: "First release of the customer app for iOS and Android.",
      status: "ACTIVE",
      startDate: day(-20),
      dueDate: day(60),
      leadMemberId: members.manager,
    },
    ["employee", "tomas"],
  );
  const office = await project(
    admin,
    {
      name: "Office move",
      description: "Relocation to the new premises, including network and access control.",
      status: "PLANNED",
      startDate: day(10),
      dueDate: day(45),
      leadMemberId: members.admin,
    },
    ["priya"],
  );

  type TaskSeed = {
    title: string;
    priority: "LOW" | "MEDIUM" | "HIGH" | "URGENT";
    due: number | null;
    assignee: PersonKey | null;
    /** The statuses the task moves through after it is created, in order, and who moves it. */
    then?: { status: "IN_PROGRESS" | "IN_REVIEW" | "DONE" | "CANCELLED"; by: TenantContext }[];
  };
  const addTasks = async (creator: TenantContext, projectId: string, tasks: TaskSeed[]) => {
    for (const task of tasks) {
      if ((await db().task.count({ where: { projectId, title: task.title } })) > 0) continue;
      const { id } = await createTask(creator, projectId, {
        title: task.title,
        description: null,
        priority: task.priority,
        dueDate: task.due === null ? null : day(task.due),
        assigneeMemberId: task.assignee === null ? null : members[task.assignee],
      });
      for (const step of task.then ?? []) await setTaskStatus(step.by, projectId, id, step.status);
    }
  };
  await addTasks(manager, website.id, [
    { title: "Audit the current site's content", priority: "MEDIUM", due: -25, assignee: "lina", then: [{ status: "IN_PROGRESS", by: lina }, { status: "DONE", by: lina }] },
    { title: "Design the new home page", priority: "HIGH", due: -10, assignee: "lina", then: [{ status: "IN_PROGRESS", by: lina }, { status: "IN_REVIEW", by: lina }, { status: "DONE", by: manager }] },
    { title: "Build the page templates", priority: "HIGH", due: 5, assignee: "employee", then: [{ status: "IN_PROGRESS", by: employee }] },
    { title: "Checkout: card and bank transfer", priority: "URGENT", due: -3, assignee: "tomas", then: [{ status: "IN_PROGRESS", by: tomas }] },
    { title: "Accessibility review", priority: "HIGH", due: 9, assignee: "lina", then: [{ status: "IN_PROGRESS", by: lina }, { status: "IN_REVIEW", by: lina }] },
    { title: "Redirects from the old addresses", priority: "MEDIUM", due: 14, assignee: "employee" },
    { title: "Launch checklist", priority: "MEDIUM", due: 20, assignee: null },
    { title: "Migrate the blog archive", priority: "LOW", due: null, assignee: "tomas", then: [{ status: "CANCELLED", by: manager }] },
  ]);
  await addTasks(manager, mobile.id, [
    { title: "Choose the navigation pattern", priority: "MEDIUM", due: -12, assignee: "employee", then: [{ status: "IN_PROGRESS", by: employee }, { status: "DONE", by: employee }] },
    { title: "Sign-in and account screens", priority: "HIGH", due: 7, assignee: "employee", then: [{ status: "IN_PROGRESS", by: employee }] },
    { title: "Push notification service", priority: "MEDIUM", due: 18, assignee: "tomas" },
    { title: "Offline mode for orders", priority: "HIGH", due: 30, assignee: "tomas" },
    { title: "Store listings and screenshots", priority: "LOW", due: 50, assignee: null },
  ]);
  await addTasks(admin, office.id, [
    { title: "Confirm the lease start date", priority: "HIGH", due: 3, assignee: "priya", then: [{ status: "IN_PROGRESS", by: finance }] },
    { title: "Order desks and chairs", priority: "MEDIUM", due: 15, assignee: null },
    { title: "Network and access control quote", priority: "MEDIUM", due: 12, assignee: "priya" },
  ]);

  // --- Clients, invoices and payments ---------------------------------------------------
  // Clients, invoices and payments are for owners and admins to change;
  // managers (Priya, the finance manager, included) can only read them.
  const client = async (name: string, companyName: string, contact: string) =>
    (await db().client.findFirst({ where: { organizationId, name }, select: { id: true } })) ??
    (await createClient(admin, {
      name,
      companyName,
      email: `${contact}@clients.${DEMO_DOMAIN}`,
      phone: null,
      billingAddress: null,
      notes: null,
    }));
  const harbour = await client("Harbour Outfitters", "Harbour Outfitters Ltd", "accounts.harbour");
  const meridian = await client("Meridian Health", "Meridian Health Group", "billing.meridian");
  const atlas = await client("Atlas Logistics", "Atlas Logistics BV", "finance.atlas");

  /** An invoice is recognised on a later run by the description of its first line. */
  const invoice = async (
    clientId: string,
    issued: number | null,
    due: number | null,
    items: [string, string, string][],
    options: { taxRate?: string; discount?: string; issue?: boolean; payments?: [string, number, "BANK_TRANSFER" | "CARD"][] } = {},
  ) => {
    const first = items[0];
    if (!first) throw new Error("A demo invoice needs at least one line.");
    const line = await db().invoiceItem.findFirst({
      where: { organizationId, description: first[0] },
      select: { invoice: { select: { id: true, status: true } } },
    });
    const found =
      line?.invoice ??
      {
        status: "DRAFT" as const,
        ...(await createInvoice(admin, {
          clientId,
          issueDate: issued === null ? null : day(issued),
          dueDate: due === null ? null : day(due),
          discount: options.discount ?? null,
          taxRate: options.taxRate ?? null,
          notes: null,
          items: items.map(([description, quantity, unitPrice]) => ({ description, quantity, unitPrice })),
        })),
      };
    if (options.issue === false) return;
    if (found.status === "DRAFT") await issueInvoice(admin, found.id);
    const recorded = await db().payment.count({ where: { invoiceId: found.id } });
    for (const [amount, paidOn, method] of (options.payments ?? []).slice(recorded)) {
      await recordPayment(admin, found.id, { amount, paidOn: day(paidOn), method, reference: null, notes: null });
    }
  };
  // Paid in full, in two parts.
  await invoice(harbour.id, -50, -20, [["Brand and website design", "1", "8400.00"], ["Photography direction", "2", "650.00"]], {
    taxRate: "20",
    payments: [["6000.00", -30, "BANK_TRANSFER"], ["5640.00", -22, "BANK_TRANSFER"]],
  });
  // Partly paid and now overdue.
  await invoice(meridian.id, -35, -5, [["Patient portal: discovery", "1", "4200.00"], ["Workshops", "3", "900.00"]], {
    taxRate: "20",
    payments: [["3000.00", -12, "CARD"]],
  });
  // Issued, not yet due.
  await invoice(atlas.id, -6, 24, [["Tracking dashboard: phase one", "1", "12500.00"]], { discount: "500.00", taxRate: "21" });
  await invoice(harbour.id, -3, 27, [["Website maintenance (monthly)", "1", "1200.00"]], { taxRate: "20" });
  // Still a draft.
  await invoice(meridian.id, null, null, [["Patient portal: build", "1", "18000.00"]], { issue: false });

  // --- Expenses ---------------------------------------------------------------------------
  const categories = new Map((await listCategories(admin)).map((category) => [category.name, category.id]));
  const category = async (name: string) => categories.get(name) ?? (await createCategory(admin, name)).id;
  const travel = await category("Travel");
  const software = await category("Software");
  const equipment = await category("Equipment");

  /** Files an expense and takes it through `steps`, unless an earlier run already filed it. */
  const expense = async (
    by: TenantContext,
    title: string,
    vendor: string,
    amount: string,
    categoryId: string,
    date: number,
    steps: (id: string) => Promise<void> = async () => {},
  ) => {
    if ((await db().expense.count({ where: { organizationId, title } })) > 0) return;
    const { id } = await createExpense(by, { title, description: null, vendor, receiptReference: null, amount, categoryId, expenseDate: day(date) });
    await steps(id);
  };

  // Approved by a manager and reimbursed by an admin.
  await expense(employee, "Train to client workshop", "Great Western Railway", "86.40", travel, -28, async (id) => {
    await submitExpense(employee, id);
    await approveExpense(manager, id);
    await markExpensePaid(admin, id);
  });
  // Approved, waiting to be paid.
  await expense(lina, "Design tool licence (annual)", "Figma", "180.00", software, -9, async (id) => {
    await submitExpense(lina, id);
    await approveExpense(finance, id);
  });
  // Waiting for a decision.
  await expense(tomas, "Second monitor", "Dell", "329.00", equipment, -4, (id) => submitExpense(tomas, id));
  await expense(employee, "Hotel: Atlas kick-off", "Premier Inn", "214.50", travel, -2, (id) => submitExpense(employee, id));
  // Sent back.
  await expense(tomas, "Taxi from the airport", "City Cabs", "64.00", travel, -15, async (id) => {
    await submitExpense(tomas, id);
    await rejectExpense(manager, id, "Please attach the receipt and resubmit.");
  });
  // Not submitted yet. This is the last step: see LAST_STEP.
  await expense(lina, LAST_STEP, "UX London", "540.00", travel, -1);

  return { created: true, slug: DEMO_SLUG, people };
}