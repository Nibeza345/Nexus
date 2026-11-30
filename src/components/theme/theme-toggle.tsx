"use client";

import { useLayoutEffect } from "react";
import { MonitorIcon, MoonIcon, SunIcon } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

import { themePreferences, type ThemePreference } from "./theme-constants";
import {
  applyTheme,
  setThemePreference,
  useThemePreference,
} from "./theme-store";

const options: Record<
  ThemePreference,
  { label: string; icon: typeof SunIcon }
> = {
  light: { label: "Light", icon: SunIcon },
  dark: { label: "Dark", icon: MoonIcon },
  system: { label: "System", icon: MonitorIcon },
};

export function ThemeToggle() {
  const preference = useThemePreference();

  // In development, React Strict Mode remounts and resets attributes on
  // <html> that it does not manage, dropping the class set by ThemeScript.
  // Re-applying before paint restores it. A no-op in production.
  useLayoutEffect(() => {
    applyTheme();
  }, []);

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button variant="ghost" size="icon" aria-label="Change theme" />
        }
      >
        {/* Both icons render; CSS picks one, so there is no hydration mismatch. */}
        <SunIcon className="dark:hidden" />
        <MoonIcon className="hidden dark:block" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-36">
        <DropdownMenuRadioGroup
          value={preference}
          onValueChange={(value) =>
            setThemePreference(value as ThemePreference)
          }
        >
          {themePreferences.map((value) => {
            const { label, icon: Icon } = options[value];
            return (
              <DropdownMenuRadioItem key={value} value={value}>
                <Icon />
                {label}
              </DropdownMenuRadioItem>
            );
          })}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
