"use client";

import { useEffect } from "react";
import { TriangleAlertIcon } from "lucide-react";

import { Button } from "@/components/ui/button";

/**
 * Shown when a section's figures could not be computed. The page says so
 * instead of showing zeros: a figure that failed to load is not a figure.
 */
export default function AnalyticsError({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <div className="rounded-xl border border-dashed px-4 py-10 text-center" role="alert" data-testid="analytics-error">
      <TriangleAlertIcon className="mx-auto size-6 text-destructive" aria-hidden="true" />
      <h1 className="mt-3 text-lg font-semibold">These figures could not be loaded</h1>
      <p className="mx-auto mt-1 max-w-md text-sm text-muted-foreground">
        Nothing is shown rather than numbers that might be wrong. Your data has not been changed.
      </p>
      <Button onClick={() => retry()} className="mt-4">
        Try again
      </Button>
    </div>
  );
}
