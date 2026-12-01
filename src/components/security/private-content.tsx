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
 * A page that has shown private content is recognised in two ways, and
 * either is enough:
 *
 *  - an element the marker renders (`data-private-content`). It is part of
 *    the server's HTML, so it is in the document as soon as the page is, and
 *    it is still there while Next.js keeps that page mounted but hidden. This
 *    does not depend on any effect having run: someone who signs out the
 *    instant the page appears, before it has finished hydrating, is covered.
 *  - a flag on the document's global object, set by an effect. It covers a
 *    private page that is no longer in the document but whose data may still
 *    be in client-side caches.
 *
 * Both are reset by exactly the event that clears the data, a full page
 * load, which also makes a reload loop impossible: the freshly loaded
 * signed-out page has neither.
 *
 * The flag is deliberately not a module-level variable. The marker and the
 * guard are rendered by different routes, and one global per document does
 * not depend on how a bundler splits or instantiates this module.
 */
const FLAG = Symbol.for("nexus.documentHasShownPrivateContent");
type Flagged = typeof globalThis & { [FLAG]?: boolean };

export function PrivateContentMarker() {
  useEffect(() => {
    (globalThis as Flagged)[FLAG] = true;
  }, []);
  return <span hidden data-private-content="" />;
}

export function SignedOutGuard() {
  // Layout effect: runs before the browser paints the signed-out page, and
  // again each time a preserved page becomes visible.
  useLayoutEffect(() => {
    const held = (globalThis as Flagged)[FLAG] === true || document.querySelector("[data-private-content]") !== null;
    if (held) window.location.replace(window.location.href);
  }, []);
  return null;
}