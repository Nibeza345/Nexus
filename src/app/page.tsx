import { SiteHeader } from "@/components/layout/site-header";
import { siteConfig } from "@/config/site";
import { SystemStatus } from "@/features/system-status/system-status";

const modules = [
  ["People", "Directory, departments, roles and invitations."],
  ["Projects", "Owners, teams, deadlines and progress."],
  ["Tasks", "Assignment, priorities, board and list views."],
  ["Finance", "Invoices, expenses and financial summaries."],
  ["Analytics", "Live figures for delivery and revenue."],
  ["Activity", "Notifications and an audit trail per organization."],
] as const;

export default function HomePage() {
  return (
    <>
      <SiteHeader />
      <main className="mx-auto w-full max-w-5xl flex-1 px-4 py-16 sm:px-6 sm:py-24">
        <div className="grid gap-12 lg:grid-cols-[1fr_22rem] lg:items-start">
          <div>
            <p className="text-sm font-medium text-primary">
              {siteConfig.tagline}
            </p>
            <h1 className="mt-3 max-w-xl text-4xl font-semibold tracking-tight text-balance sm:text-5xl">
              Everything your organization runs on.
            </h1>
            <p className="mt-5 max-w-lg text-base leading-7 text-pretty text-muted-foreground">
              {siteConfig.description} Each organization&apos;s data is
              isolated, and every action is checked against the member&apos;s
              role on the server.
            </p>
          </div>
          <SystemStatus />
        </div>

        <section aria-labelledby="modules-heading" className="mt-20">
          <h2
            id="modules-heading"
            className="text-xs font-medium tracking-wider text-muted-foreground uppercase"
          >
            Modules
          </h2>
          <ul className="mt-4 grid gap-px overflow-hidden rounded-xl border bg-border sm:grid-cols-2 lg:grid-cols-3">
            {modules.map(([name, summary]) => (
              <li key={name} className="bg-card p-4">
                <p className="text-sm font-medium">{name}</p>
                <p className="mt-1 text-sm text-muted-foreground">{summary}</p>
              </li>
            ))}
          </ul>
        </section>
      </main>
    </>
  );
}
