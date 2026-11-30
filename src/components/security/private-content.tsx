"use client";

import { useEffect, useLayoutEffect } from "react";

/**
 * Makes sure a signed-out browser holds none of the previous user's data.
 *
 * Next.js keeps recently visited pages mounted but hidden so that Back is
 * instant. After a sign-out (or an expired or revoked session) that hidden
 * copy of a signed-in page would stay in the document: not displayed, but
 * readable by anyone with access to the same browser. Dropping it needs a
 * full page load, which discards all client-side state.
 *
 * Two pieces cooperate:
 *  - `PrivateContentMarker` is rendered by pages that show a user's data.
 *  - `SignedOutGuard` is rendered by the signed-out pages. If this document
 *    has shown private content, it reloads itself once.
 *
 * The flag lives in module scope on purpose: it survives client-side
 * navigation and is reset by exactly the event that clears the data, a
 * full page load. That also makes a reload loop impossible.
 */
let documentHasShownPrivateContent = false;

export function PrivateContentMarker() {
  useEffect(() => {
    documentHasShownPrivateContent = true;
  }, []);
  return null;
}

export function SignedOutGuard() {
  // Layout effect: runs before the browser paints the signed-out page, and
  // again each time a preserved page becomes visible.
  useLayoutEffect(() => {
    if (documentHasShownPrivateContent) {
      window.location.replace(window.location.href);
    }
  }, []);
  return null;
}
