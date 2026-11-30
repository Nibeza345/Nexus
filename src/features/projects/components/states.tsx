import Link from "next/link";
import { notFound } from "next/navigation";
import { LockIcon, SearchXIcon } from "lucide-react";

import { buttonVariants } from "@/components/ui/button";
import { DomainError } from "@/server/errors";

/** Shown when the viewer can reach a page but their role does not allow what it is for. */
export function PermissionDenied({ title, children, backHref, backLabel }: { title: string; children: React.ReactNode; backHref: string; backLabel: string }) {
  return (
    <div className="rounded-xl border border-dashed px-4 py-10 text-center" data-testid="permission-denied">
      <LockIcon className="mx-auto size-6 text-muted-foreground" aria-hidden="true" />
      <h1 className="mt-3 text-lg font-semibold">{title}</h1>
      <p className="mx-auto mt-1 max-w-md text-sm text-muted-foreground">{children}</p>
      <Link href={backHref} className={buttonVariants({ variant: "outline", className: "mt-4" })}>
        {backLabel}
      </Link>
    </div>
  );
}

export function EmptyState({ title, children, action, testId }: { title: string; children?: React.ReactNode; action?: React.ReactNode; testId: string }) {
  return (
    <div className="rounded-xl border border-dashed px-4 py-10 text-center" data-testid={testId}>
      <SearchXIcon className="mx-auto size-6 text-muted-foreground" aria-hidden="true" />
      <p className="mt-3 text-sm font-medium">{title}</p>
      {children ? <p className="mx-auto mt-1 max-w-md text-sm text-muted-foreground">{children}</p> : null}
      {action ? <div className="mt-4">{action}</div> : null}
    </div>
  );
}

/**
 * Awaits a read and turns "not found" (which also covers "not yours" and
 * "another organization's") into the not-found page. Everything else
 * propagates to the error boundary.
 */
export async function orNotFound<T>(read: Promise<T>): Promise<T> {
  try {
    return await read;
  } catch (error) {
    if (error instanceof DomainError && error.kind === "not_found") notFound();
    throw error;
  }
}

const first = (value: string | string[] | undefined): string | undefined => (Array.isArray(value) ? value[0] : value);

/** A query-string value if it is one of the allowed ones, else undefined. */
export function oneOf<T extends string>(value: string | string[] | undefined, allowed: readonly T[]): T | undefined {
  const candidate = first(value);
  return allowed.includes(candidate as T) ? (candidate as T) : undefined;
}

export const queryText = (value: string | string[] | undefined): string => (first(value) ?? "").slice(0, 100);
