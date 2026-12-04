"use client";

import { useEffect } from "react";
import { TriangleAlertIcon } from "lucide-react";

import { Button } from "@/components/ui/button";
import { referenceOf } from "@/lib/error-reference";

/**
 * What a person sees when a page could not be shown. It says that something
 * failed, that nothing was changed, and offers another try.
 *
 * It never shows what went wrong. In production the framework replaces a
 * server error's message before it reaches the browser and supplies only a
 * `digest`: an opaque reference that matches one line in the server log. That
 * reference is shown, so that someone reporting the problem can quote it.
 */
export function ErrorPanel({
  error,
  retry,
  title = "Something went wrong",
  description = "The page could not be loaded. Your data has not been changed.",
  headingLevel = 1,
}: {
  error: unknown;
  retry: () => void;
  title?: string;
  description?: string;
  headingLevel?: 1 | 2;
}) {
  const digest = referenceOf(error);

  useEffect(() => {
    // The browser console gets the reference only; the details are in the server log.
    console.error("A page failed to load.", digest ? `Reference: ${digest}` : "");
  }, [digest]);

  const Heading = headingLevel === 1 ? "h1" : "h2";
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-4 px-4 py-24 text-center" role="alert" data-testid="error-panel">
      <span className="flex size-10 items-center justify-center rounded-full bg-destructive/10 text-destructive">
        <TriangleAlertIcon className="size-5" aria-hidden="true" />
      </span>
      <div>
        <Heading className="text-lg font-semibold">{title}</Heading>
        <p className="mx-auto mt-1 max-w-sm text-sm text-muted-foreground">{description}</p>
        {digest ? (
          <p className="mt-2 text-xs text-muted-foreground">
            Reference: <span className="font-mono">{digest}</span>
          </p>
        ) : null}
      </div>
      <Button onClick={() => retry()}>Try again</Button>
    </div>
  );
}
