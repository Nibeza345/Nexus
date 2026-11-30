import { CircleCheckIcon, TriangleAlertIcon } from "lucide-react";

import { cn } from "@/lib/utils";

import { Skeleton } from "@/components/ui/skeleton";

/** Title, description and body of an authentication page. */
export function AuthCard({
  title,
  description,
  children,
  footer,
}: {
  title: string;
  description?: React.ReactNode;
  children: React.ReactNode;
  footer?: React.ReactNode;
}) {
  return (
    <div>
      <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
      {description ? (
        <p className="mt-2 text-sm text-pretty text-muted-foreground">{description}</p>
      ) : null}
      <div className="mt-6">{children}</div>
      {footer ? <p className="mt-6 text-sm text-muted-foreground">{footer}</p> : null}
    </div>
  );
}

/** A neutral confirmation shown above a form, e.g. after a password reset. */
export function Notice({
  children,
  tone = "success",
}: {
  children: React.ReactNode;
  tone?: "success" | "warning";
}) {
  const Icon = tone === "warning" ? TriangleAlertIcon : CircleCheckIcon;
  return (
    <p
      role="status"
      data-tone={tone}
      className={cn(
        "mb-4 flex items-start gap-2 rounded-lg border px-3 py-2 text-sm",
        tone === "warning"
          ? "border-warning/30 bg-warning/10 text-warning"
          : "border-success/25 bg-success/10 text-success",
      )}
    >
      <Icon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
      <span>{children}</span>
    </p>
  );
}

/** Placeholder while the request-dependent part of a form page streams in. */
export function FormSkeleton({ fields = 2 }: { fields?: number }) {
  return (
    <div className="space-y-4" aria-hidden="true">
      {Array.from({ length: fields }, (_, index) => (
        <div key={index} className="space-y-1.5">
          <Skeleton className="h-4 w-24" />
          <Skeleton className="h-8 w-full" />
        </div>
      ))}
      <Skeleton className="h-9 w-full" />
    </div>
  );
}
