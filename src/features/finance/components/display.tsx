import Link from "next/link";
import {
  BanIcon,
  CircleCheckIcon,
  CircleDashedIcon,
  CircleDotIcon,
  CircleXIcon,
  ClockIcon,
  ThumbsUpIcon,
  TriangleAlertIcon,
  type LucideIcon,
} from "lucide-react";

import { NoticeToast } from "@/components/feedback/notice-toast";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Notice } from "@/features/auth/components/auth-card";
import { organizationNoticeFor } from "@/features/organizations/notices";
import { cn } from "@/lib/utils";
import { displayStored } from "@/server/finance/money";
import { expenseStatusLabels, invoiceStatusLabels, type ExpenseStatus, type InvoiceStatus } from "@/server/rbac/finance";

/** Presentation shared by the finance pages. No data access here. */

export interface MoneyValue {
  amount: string;
  currency: string;
}

/** "USD 1,234.50": the code is always part of the text. Formatting never goes through a float. */
export const formatMoney = (value: MoneyValue): string => displayStored(value.amount, value.currency);

export function Amount({ value, className, testId }: { value: MoneyValue; className?: string; testId?: string }) {
  return (
    <span className={cn("tabular whitespace-nowrap", className)} data-testid={testId}>
      {formatMoney(value)}
    </span>
  );
}

const isoDate = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeZone: "UTC" });
/** A calendar day (YYYY-MM-DD) for reading. */
export const formatDay = (day: string | null): string => (day ? isoDate.format(new Date(`${day}T00:00:00.000Z`)) : "Not set");
export const formatInstant = (instant: Date): string => isoDate.format(instant);

// Each status has its own icon and its own words: colour only reinforces them.
const invoiceStyles: Record<InvoiceStatus, { icon: LucideIcon; className: string }> = {
  DRAFT: { icon: CircleDashedIcon, className: "text-muted-foreground" },
  ISSUED: { icon: ClockIcon, className: "border-info/25 bg-info/10 text-info" },
  PARTIALLY_PAID: { icon: CircleDotIcon, className: "border-warning/30 bg-warning/10 text-warning" },
  PAID: { icon: CircleCheckIcon, className: "border-success/25 bg-success/10 text-success" },
  VOID: { icon: BanIcon, className: "text-muted-foreground line-through" },
};

export function InvoiceStatusBadge({ status, overdue = false }: { status: InvoiceStatus; overdue?: boolean }) {
  const { icon: Icon, className } = invoiceStyles[status];
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      <Badge variant="outline" className={className} data-testid="invoice-status" data-status={status}>
        <Icon aria-hidden="true" />
        {invoiceStatusLabels[status]}
      </Badge>
      {overdue ? (
        <Badge variant="outline" className="border-destructive/25 bg-destructive/10 text-destructive" data-testid="invoice-overdue">
          <TriangleAlertIcon aria-hidden="true" />
          Overdue
        </Badge>
      ) : null}
    </span>
  );
}

const expenseStyles: Record<ExpenseStatus, { icon: LucideIcon; className: string }> = {
  DRAFT: { icon: CircleDashedIcon, className: "text-muted-foreground" },
  SUBMITTED: { icon: ClockIcon, className: "border-info/25 bg-info/10 text-info" },
  APPROVED: { icon: ThumbsUpIcon, className: "border-warning/30 bg-warning/10 text-warning" },
  REJECTED: { icon: CircleXIcon, className: "border-destructive/25 bg-destructive/10 text-destructive" },
  PAID: { icon: CircleCheckIcon, className: "border-success/25 bg-success/10 text-success" },
};

export function ExpenseStatusBadge({ status }: { status: ExpenseStatus }) {
  const { icon: Icon, className } = expenseStyles[status];
  return (
    <Badge variant="outline" className={className} data-testid="expense-status" data-status={status}>
      <Icon aria-hidden="true" />
      {expenseStatusLabels[status]}
    </Badge>
  );
}

/** Previous / next links for a server-paginated list. `href` builds the address of a page with the current filters. */
export function Pagination({ page, pageCount, href, testId }: { page: number; pageCount: number; href: (page: number) => string; testId: string }) {
  if (pageCount <= 1) return null;
  return (
    <nav aria-label="Pages" className="flex items-center justify-between gap-3" data-testid={testId}>
      {page > 1 ? (
        <Link href={href(page - 1)} className={buttonVariants({ variant: "outline" })} rel="prev">
          Previous
        </Link>
      ) : (
        <span />
      )}
      <p className="text-sm text-muted-foreground">
        Page {page} of {pageCount}
      </p>
      {page < pageCount ? (
        <Link href={href(page + 1)} className={buttonVariants({ variant: "outline" })} rel="next">
          Next
        </Link>
      ) : (
        <span />
      )}
    </nav>
  );
}

/** An address with the given query values; empty ones are left out. */
export function withQuery(base: string, values: Record<string, string | number | undefined | null | false>): string {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) {
    if (value !== undefined && value !== null && value !== false && value !== "") query.set(key, String(value));
  }
  const text = query.toString();
  return text ? `${base}?${text}` : base;
}

export const pageNumber = (value: string): number => {
  const parsed = Number.parseInt(value, 10);
  return Number.isNaN(parsed) ? 1 : parsed;
};

/** The confirmation carried in the address after a successful action: inline, and as a toast. */
export function PageNotice({ value }: { value: string | string[] | undefined }) {
  const notice = organizationNoticeFor(value);
  if (!notice) return null;
  return (
    <div className="print:hidden">
      <Notice>{notice}</Notice>
      <NoticeToast message={notice} />
    </div>
  );
}

export const linkClass = "text-primary underline-offset-4 hover:underline";