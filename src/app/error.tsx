"use client";

import { ErrorPanel } from "@/components/layout/error-panel";

/** Any page outside an organization that fails to render. */
export default function Error({ error, retry }: { error: unknown; retry: () => void }) {
  return (
    <main className="flex flex-1 flex-col">
      <ErrorPanel error={error} retry={retry} />
    </main>
  );
}
