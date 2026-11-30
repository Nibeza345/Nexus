import { Suspense } from "react";
import { connection } from "next/server";

import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { checkDatabase } from "@/server/db/health";

/**
 * Live infrastructure status. The static frame is prerendered; the database
 * row streams in per request behind Suspense.
 */
export function SystemStatus() {
  return (
    <section
      aria-labelledby="system-status-heading"
      className="rounded-xl border bg-card"
    >
      <h2
        id="system-status-heading"
        className="border-b px-4 py-3 text-sm font-medium"
      >
        System status
      </h2>
      <dl className="divide-y text-sm">
        <StatusRow label="Application">
          <StatusBadge tone="success">Running</StatusBadge>
        </StatusRow>
        <StatusRow label="Database">
          <Suspense fallback={<Skeleton className="h-5 w-28" />}>
            <DatabaseStatus />
          </Suspense>
        </StatusRow>
      </dl>
    </section>
  );
}

async function DatabaseStatus() {
  // Wait for a real request: this must never be captured at build time.
  await connection();
  const health = await checkDatabase();

  if (!health.ok) {
    return (
      <span className="flex flex-wrap items-center justify-end gap-2">
        <span className="text-xs text-muted-foreground">
          Start it with <code className="font-mono">npm run db:up</code>
        </span>
        <StatusBadge tone="destructive">Unreachable</StatusBadge>
      </span>
    );
  }

  return (
    <span className="flex items-center gap-2">
      <span className="tabular text-xs text-muted-foreground">
        {health.latencyMs} ms
      </span>
      <StatusBadge tone="success">Connected</StatusBadge>
    </span>
  );
}

function StatusRow({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex min-h-11 items-center justify-between gap-4 px-4 py-2">
      <dt className="text-muted-foreground">{label}</dt>
      <dd data-testid={`status-${label.toLowerCase()}`}>{children}</dd>
    </div>
  );
}

const toneClasses = {
  success: "border-success/25 bg-success/10 text-success",
  destructive: "border-destructive/25 bg-destructive/10 text-destructive",
} as const;

function StatusBadge({
  tone,
  children,
}: {
  tone: keyof typeof toneClasses;
  children: React.ReactNode;
}) {
  return (
    <Badge variant="outline" className={toneClasses[tone]}>
      <span aria-hidden="true" className="size-1.5 rounded-full bg-current" />
      {children}
    </Badge>
  );
}
