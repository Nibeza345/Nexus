import { Skeleton } from "@/components/ui/skeleton";

/** Shown while a section's figures are being computed. */
export default function AnalyticsLoading() {
  return (
    <div className="space-y-6" role="status" aria-label="Loading analytics">
      <Skeleton className="h-7 w-56" />
      <Skeleton className="h-9 w-full max-w-xl" />
      <Skeleton className="h-28 w-full rounded-xl" />
      <Skeleton className="h-64 w-full rounded-xl" />
    </div>
  );
}
