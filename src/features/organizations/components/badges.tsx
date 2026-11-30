import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import { roleLabels, type MemberStatus, type Role } from "@/server/rbac/roles";

const roleStyles: Record<Role, string> = {
  OWNER: "border-primary/30 bg-primary/10 text-primary",
  ADMIN: "border-info/25 bg-info/10 text-info",
  MANAGER: "border-success/25 bg-success/10 text-success",
  EMPLOYEE: "",
};

export function RoleBadge({ role, className }: { role: Role; className?: string }) {
  return (
    <Badge variant="outline" className={cn(roleStyles[role], className)} data-role={role}>
      {roleLabels[role]}
    </Badge>
  );
}

export function StatusBadge({ status }: { status: MemberStatus }) {
  if (status === "ACTIVE") return null;
  return (
    <Badge
      variant="outline"
      className={
        status === "SUSPENDED"
          ? "border-warning/30 bg-warning/10 text-warning"
          : "border-destructive/25 bg-destructive/10 text-destructive"
      }
    >
      {status === "SUSPENDED" ? "Suspended" : "Removed"}
    </Badge>
  );
}

/** The organization's initial on its brand colour (or the primary colour). */
export function OrganizationAvatar({
  name,
  brandColor,
  className,
}: {
  name: string;
  brandColor: string | null;
  className?: string;
}) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "flex size-6 shrink-0 items-center justify-center rounded-md text-xs font-semibold",
        brandColor ? "text-white" : "bg-primary text-primary-foreground",
        className,
      )}
      // The colour is validated as #rrggbb by the schema and by a database
      // CHECK constraint before it can be stored.
      style={brandColor ? { backgroundColor: brandColor } : undefined}
    >
      {name.trim().charAt(0).toUpperCase() || "?"}
    </span>
  );
}
