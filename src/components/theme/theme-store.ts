"use client";

import { useSyncExternalStore } from "react";

import {
  THEME_STORAGE_KEY,
  themePreferences,
  type ThemePreference,
} from "./theme-constants";

/**
 * Theme preference store.
 *
 * The preference lives in localStorage and is applied as a `dark` class on
 * <html>. `ThemeScript` applies it before first paint; this module keeps it
 * in sync afterwards. `useSyncExternalStore` gives the server render a fixed
 * snapshot ("system"), so reading the preference never causes a hydration
 * mismatch.
 */
const listeners = new Set<() => void>();

function isThemePreference(value: unknown): value is ThemePreference {
  return themePreferences.includes(value as ThemePreference);
}

function readPreference(): ThemePreference {
  try {
    const stored = window.localStorage.getItem(THEME_STORAGE_KEY);
    return isThemePreference(stored) ? stored : "system";
  } catch {
    // Storage can be blocked (private mode, strict settings). Fall back.
    return "system";
  }
}

/** Applies the stored preference to the document. Safe to call repeatedly. */
export function applyTheme(): void {
  const preference = readPreference();
  const dark =
    preference === "dark" ||
    (preference === "system" &&
      window.matchMedia("(prefers-color-scheme: dark)").matches);
  const root = document.documentElement;
  root.classList.toggle("dark", dark);
  root.style.colorScheme = dark ? "dark" : "light";
}

export function setThemePreference(preference: ThemePreference): void {
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, preference);
  } catch {
    // Not persisted, but still applied for this page view below.
  }
  applyTheme();
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);

  // Follow OS changes while on "system", and changes made in other tabs.
  const media = window.matchMedia("(prefers-color-scheme: dark)");
  const onExternalChange = () => {
    applyTheme();
    listener();
  };
  media.addEventListener("change", onExternalChange);
  window.addEventListener("storage", onExternalChange);

  return () => {
    listeners.delete(listener);
    media.removeEventListener("change", onExternalChange);
    window.removeEventListener("storage", onExternalChange);
  };
}

export function useThemePreference(): ThemePreference {
  return useSyncExternalStore(subscribe, readPreference, () => "system");
}
