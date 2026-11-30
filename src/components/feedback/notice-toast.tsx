"use client";

import { useEffect } from "react";
import { toast } from "sonner";

/**
 * Shows a confirmation as a toast, once, when a page loads with a notice.
 *
 * The same message is also rendered in the page (`Notice`), so it is there
 * for people who miss a transient toast, for assistive technology, and when
 * JavaScript is off. The message is one of a closed list chosen on the
 * server; nothing from the URL is displayed.
 */
export function NoticeToast({ message, tone = "success" }: { message: string; tone?: "success" | "warning" }) {
  useEffect(() => {
    // The id stops a repeat if the effect runs again for the same message.
    if (tone === "warning") toast.warning(message, { id: `notice:${message}` });
    else toast.success(message, { id: `notice:${message}` });
  }, [message, tone]);
  return null;
}