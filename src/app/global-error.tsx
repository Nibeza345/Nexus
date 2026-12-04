"use client";

import { useEffect } from "react";

import { ErrorPanel } from "@/components/layout/error-panel";
import { applyTheme } from "@/components/theme/theme-store";

import "./globals.css";

/**
 * The last resort: the root layout itself failed, so this replaces it and
 * must bring its own document: the stylesheet, and the saved theme, which is
 * normally applied by a script in the layout that did not run.
 */
export default function GlobalError({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => applyTheme(), []);

  return (
    <html lang="en" className="h-full antialiased" suppressHydrationWarning>
      <head>
        <title>Something went wrong · NEXUS</title>
      </head>
      <body className="flex min-h-full flex-col bg-background text-foreground">
        <main className="flex flex-1 flex-col">
          <ErrorPanel
            error={error}
            retry={retry}
            description="NEXUS could not show this page. Your data has not been changed. Try again in a moment."
          />
        </main>
      </body>
    </html>
  );
}
