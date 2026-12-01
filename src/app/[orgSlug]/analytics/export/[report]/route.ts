import { connection } from "next/server";

import { canExport, EXPORT_REPORTS, type ExportReport } from "@/server/analytics/access";
import { CSV_BOM, csvFileName } from "@/server/analytics/csv";
import { exportFinance } from "@/server/analytics/finance";
import { resolveRange } from "@/server/analytics/range";
import { exportProjects, exportTaskReport, TASK_PERIOD_BASES, TASK_STATES, type TaskReportFilter } from "@/server/analytics/work";
import { exportWorkforce } from "@/server/analytics/workforce";
import { todayUtc } from "@/server/finance/shared";
import { isUuid } from "@/server/projects/access";
import { TASK_PRIORITIES, TASK_STATUSES } from "@/server/rbac/projects";
import type { TenantContext } from "@/server/tenant/context";
import { requireTenant } from "@/server/tenant/require-tenant";

/**
 * CSV exports of the analytics reports.
 *
 * A GET endpoint, reached by a plain link. It is protected exactly like the
 * pages it sits beside:
 * - the proxy answers 404 for anyone who is not an active member, and sends
 *   signed-out visitors to sign-in, before this code runs;
 * - `requireTenant` resolves the organization from the session again here,
 *   and does not depend on the proxy having run;
 * - a report the viewer's role may not have, and a report name that does not
 *   exist, are both a plain 404: the response does not say which;
 * - the rows come from the same service functions as the pages, with the
 *   same scope and the same filters, so an export cannot contain a record
 *   its reader could not open.
 *
 * Nothing from the request reaches a header: the file name is built from the
 * report's fixed name and the resolved dates. The body is streamed a batch
 * at a time and capped, so no export holds a whole table in memory.
 */

const oneOf = <T extends string>(value: string | null, allowed: readonly T[]): T | undefined =>
  allowed.includes(value as T) ? (value as T) : undefined;

const notFound = () => new Response(null, { status: 404, headers: { "Cache-Control": "private, no-store" } });

function rowsFor(report: ExportReport, context: TenantContext, url: URL): AsyncGenerator<string> {
  const query = url.searchParams;
  const range = resolveRange({ range: query.get("range"), from: query.get("from"), to: query.get("to") }, todayUtc());
  switch (report) {
    case "projects":
      return exportProjects(context, range);
    case "tasks": {
      // The same closed lists as the task report page: an unknown value is ignored, never passed on.
      const assignee = query.get("assignee");
      const filter: TaskReportFilter = {
        status: oneOf(query.get("status"), TASK_STATUSES),
        priority: oneOf(query.get("priority"), TASK_PRIORITIES),
        state: oneOf(query.get("state"), TASK_STATES),
        basis: oneOf(query.get("basis"), TASK_PERIOD_BASES),
        assignee: assignee === "me" || assignee === "unassigned" || isUuid(assignee) ? assignee : undefined,
      };
      return exportTaskReport(context, filter, range);
    }
    case "workforce":
      return exportWorkforce(context);
    case "finance":
      return exportFinance(context, range);
  }
}

export async function GET(request: Request, { params }: { params: Promise<{ orgSlug: string; report: string }> }): Promise<Response> {
  // Never prerendered, never cached: every export is computed for the person asking.
  await connection();
  const { orgSlug, report: requested } = await params;
  const context = await requireTenant(orgSlug);

  const report = oneOf(requested, EXPORT_REPORTS);
  if (!report || !canExport(context.role, report)) return notFound();

  const url = new URL(request.url);
  const range = resolveRange({ range: url.searchParams.get("range"), from: url.searchParams.get("from"), to: url.searchParams.get("to") }, todayUtc());
  const rows = rowsFor(report, context, url);
  const encoder = new TextEncoder();

  // The first batch is produced before the response starts, so a failure to
  // compute it is an error response rather than an empty file that looks valid.
  const first = await rows.next();

  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode(CSV_BOM + (first.done ? "" : first.value)));
      if (first.done) controller.close();
    },
    async pull(controller) {
      try {
        const next = await rows.next();
        if (next.done) controller.close();
        else controller.enqueue(encoder.encode(next.value));
      } catch (error) {
        console.error("[analytics] export failed", { report, kind: error instanceof Error ? error.name : typeof error });
        controller.error(error);
      }
    },
    async cancel() {
      await rows.return(undefined);
    },
  });

  return new Response(body, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${csvFileName(report, range)}"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
