import { cn } from "@/lib/utils";
import { siteConfig } from "@/config/site";

/** NEXUS mark: an "N" on the primary colour. Follows the theme tokens. */
export function LogoMark({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      className={cn("size-6", className)}
    >
      <rect width="24" height="24" rx="6" className="fill-primary" />
      <path
        d="M7.5 16.5v-9l9 9v-9"
        className="stroke-primary-foreground"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function Logo({ className }: { className?: string }) {
  return (
    <span className={cn("inline-flex items-center gap-2", className)}>
      <LogoMark />
      <span className="text-sm font-semibold tracking-[0.14em]">
        {siteConfig.name}
      </span>
    </span>
  );
}
