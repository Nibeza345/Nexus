// Shared by the server-rendered ThemeScript and the client theme store.
// Kept out of the "use client" module: a Server Component importing a value
// from a client module receives a reference, not the value itself.
export const THEME_STORAGE_KEY = "nexus-theme";
export const themePreferences = ["light", "dark", "system"] as const;
export type ThemePreference = (typeof themePreferences)[number];
