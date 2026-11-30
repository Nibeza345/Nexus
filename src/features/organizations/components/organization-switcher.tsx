"use client";

import Link from "next/link";
import { CheckIcon, ChevronsUpDownIcon, PlusIcon } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { roleLabels, type Role } from "@/server/rbac/roles";

import { OrganizationAvatar } from "./badges";

export interface SwitcherOrganization {
  slug: string;
  name: string;
  brandColor: string | null;
  role: Role;
}

/**
 * Lists the organizations the signed-in user belongs to. Switching is plain
 * navigation to another organization's URL; the server decides, on that
 * request, whether the user may see it.
 */
export function OrganizationSwitcher({
  organizations,
  currentSlug,
}: {
  organizations: SwitcherOrganization[];
  currentSlug?: string;
}) {
  const current = organizations.find((organization) => organization.slug === currentSlug);

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button variant="ghost" size="sm" className="max-w-56 gap-2 px-2" aria-label="Switch organization" />
        }
      >
        {current ? (
          <>
            <OrganizationAvatar name={current.name} brandColor={current.brandColor} className="size-5" />
            <span className="truncate">{current.name}</span>
          </>
        ) : (
          <span>Organizations</span>
        )}
        <ChevronsUpDownIcon className="text-muted-foreground" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-64">
        <DropdownMenuGroup>
          <DropdownMenuLabel>Your organizations</DropdownMenuLabel>
          {organizations.length === 0 ? (
            <p className="px-2 py-1.5 text-sm text-muted-foreground">None yet</p>
          ) : null}
          {organizations.map((organization) => (
            <DropdownMenuItem
              key={organization.slug}
              render={<Link href={`/${organization.slug}`} />}
              className="gap-2"
            >
              <OrganizationAvatar name={organization.name} brandColor={organization.brandColor} className="size-5" />
              <span className="min-w-0 flex-1">
                <span className="block truncate">{organization.name}</span>
                <span className="block text-xs text-muted-foreground">{roleLabels[organization.role]}</span>
              </span>
              {organization.slug === currentSlug ? <CheckIcon aria-label="Current" /> : null}
            </DropdownMenuItem>
          ))}
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuItem render={<Link href="/organizations" />}>All organizations</DropdownMenuItem>
        <DropdownMenuItem render={<Link href="/organizations/new" />}>
          <PlusIcon />
          New organization
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
