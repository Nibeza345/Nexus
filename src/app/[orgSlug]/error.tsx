"use client";

import { ErrorPanel } from "@/components/layout/error-panel";

/**
 * A page of an organization that fails to render. The organization's header
 * and navigation stay in place around it (this boundary sits inside the
 * layout's <main>), so the person can go somewhere else or try again.
 */
export default function OrganizationError({ error, retry }: { error: unknown; retry: () => void }) {
  return (
    <ErrorPanel
      error={error}
      retry={retry}
      title="This page could not be loaded"
      description="Something went wrong on our side. Your data has not been changed. You can try again, or use the navigation above."
    />
  );
}
