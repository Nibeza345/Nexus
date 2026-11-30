import type { Metadata } from "next";
import { InboxIcon, PlusIcon } from "lucide-react";

import { SiteHeader } from "@/components/layout/site-header";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";

import { ToastDemo } from "./toast-demo";

export const metadata: Metadata = { title: "Design system" };

const surfaceTokens = [
  ["background", "bg-background"],
  ["card", "bg-card"],
  ["muted", "bg-muted"],
  ["secondary", "bg-secondary"],
  ["accent", "bg-accent"],
  ["border", "bg-border"],
] as const;

const semanticTokens = [
  ["primary", "bg-primary"],
  ["success", "bg-success"],
  ["warning", "bg-warning"],
  ["info", "bg-info"],
  ["destructive", "bg-destructive"],
  ["foreground", "bg-foreground"],
] as const;

const typeScale = [
  ["Page title", "text-2xl font-semibold tracking-tight", "text-2xl / 600"],
  ["Section title", "text-lg font-semibold", "text-lg / 600"],
  ["Body", "text-sm", "text-sm / 400"],
  ["Secondary", "text-sm text-muted-foreground", "text-sm / muted"],
  [
    "Overline",
    "text-xs font-medium tracking-wider text-muted-foreground uppercase",
    "text-xs / 500",
  ],
  ["1,284,930.00", "tabular font-mono text-sm", "mono / tabular"],
] as const;

export default function DesignSystemPage() {
  return (
    <>
      <SiteHeader />
      <main className="mx-auto w-full max-w-5xl flex-1 space-y-14 px-4 py-12 sm:px-6">
        <header>
          <h1 className="text-2xl font-semibold tracking-tight">
            Design system
          </h1>
          <p className="mt-2 max-w-2xl text-sm text-muted-foreground">
            The tokens and primitives every NEXUS screen is built from. Switch
            the theme in the header: each element below uses semantic tokens,
            so it adapts without component changes.
          </p>
        </header>

        <Section title="Colour" description="Surfaces, then semantic roles.">
          <div className="space-y-4">
            <Swatches tokens={surfaceTokens} />
            <Swatches tokens={semanticTokens} />
          </div>
        </Section>

        <Section
          title="Typography"
          description="Inter for interface text, Geist Mono for figures and code."
        >
          <div className="divide-y rounded-xl border bg-card">
            {typeScale.map(([sample, className, spec]) => (
              <div
                key={spec}
                className="flex items-baseline justify-between gap-6 px-4 py-3"
              >
                <span className={className}>{sample}</span>
                <span className="shrink-0 font-mono text-xs text-muted-foreground">
                  {spec}
                </span>
              </div>
            ))}
          </div>
        </Section>

        <Section title="Buttons" description="Variants, sizes and states.">
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <Button>Primary</Button>
              <Button variant="secondary">Secondary</Button>
              <Button variant="outline">Outline</Button>
              <Button variant="ghost">Ghost</Button>
              <Button variant="destructive">Destructive</Button>
              <Button disabled>Disabled</Button>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button size="sm">Small</Button>
              <Button>Default</Button>
              <Button size="lg">Large</Button>
              <Button>
                <PlusIcon data-icon="inline-start" />
                With icon
              </Button>
              <Button size="icon" variant="outline" aria-label="Add">
                <PlusIcon />
              </Button>
            </div>
          </div>
        </Section>

        <Section title="Badges" description="Status and metadata labels.">
          <div className="flex flex-wrap items-center gap-2">
            <Badge>Default</Badge>
            <Badge variant="secondary">Secondary</Badge>
            <Badge variant="outline">Outline</Badge>
            <Badge
              variant="outline"
              className="border-success/25 bg-success/10 text-success"
            >
              Active
            </Badge>
            <Badge
              variant="outline"
              className="border-warning/30 bg-warning/10 text-warning"
            >
              At risk
            </Badge>
            <Badge
              variant="outline"
              className="border-info/25 bg-info/10 text-info"
            >
              In review
            </Badge>
            <Badge variant="destructive">Overdue</Badge>
          </div>
        </Section>

        <Section title="Form controls" description="Default, invalid, disabled.">
          <div className="grid max-w-2xl gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="ds-name">Project name</Label>
              <Input id="ds-name" placeholder="Website redesign" />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="ds-email">Email</Label>
              <Input
                id="ds-email"
                type="email"
                defaultValue="not-an-email"
                aria-invalid="true"
                aria-describedby="ds-email-error"
              />
              <p id="ds-email-error" className="text-xs text-destructive">
                Enter a valid email address.
              </p>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="ds-disabled">Organization ID</Label>
              <Input id="ds-disabled" defaultValue="org_2f9a" disabled />
            </div>
          </div>
        </Section>

        <Section
          title="States"
          description="Every data view ships with loading, empty and feedback states."
        >
          <div className="grid gap-4 md:grid-cols-3">
            <Card>
              <CardHeader>
                <CardTitle>Loaded</CardTitle>
                <CardDescription>Content in a card.</CardDescription>
              </CardHeader>
              <CardContent className="flex items-center gap-3">
                <Avatar>
                  <AvatarFallback>AK</AvatarFallback>
                </Avatar>
                <div className="text-sm">
                  <p className="font-medium">Amina Keza</p>
                  <p className="text-muted-foreground">Project manager</p>
                </div>
              </CardContent>
            </Card>
            <Card>
              <CardHeader>
                <CardTitle>Loading</CardTitle>
                <CardDescription>Skeleton matches the layout.</CardDescription>
              </CardHeader>
              <CardContent className="flex items-center gap-3">
                <Skeleton className="size-8 rounded-full" />
                <div className="flex-1 space-y-2">
                  <Skeleton className="h-3.5 w-28" />
                  <Skeleton className="h-3.5 w-20" />
                </div>
              </CardContent>
            </Card>
            <Card>
              <CardHeader>
                <CardTitle>Empty</CardTitle>
                <CardDescription>Says what is missing and why.</CardDescription>
              </CardHeader>
              <CardContent className="flex flex-col items-center gap-2 py-2 text-center">
                <InboxIcon className="size-5 text-muted-foreground" />
                <p className="text-sm text-muted-foreground">No tasks yet</p>
              </CardContent>
            </Card>
          </div>
          <div className="mt-4">
            <ToastDemo />
          </div>
        </Section>
      </main>
    </>
  );
}

function Section({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children: React.ReactNode;
}) {
  return (
    <section>
      <h2 className="text-lg font-semibold">{title}</h2>
      <p className="mt-1 mb-4 text-sm text-muted-foreground">{description}</p>
      {children}
    </section>
  );
}

function Swatches({
  tokens,
}: {
  tokens: ReadonlyArray<readonly [name: string, className: string]>;
}) {
  return (
    <ul className="grid grid-cols-3 gap-3 sm:grid-cols-6">
      {tokens.map(([name, className]) => (
        <li key={name}>
          <div className={`h-12 rounded-lg border ${className}`} />
          <p className="mt-1.5 font-mono text-xs text-muted-foreground">
            {name}
          </p>
        </li>
      ))}
    </ul>
  );
}
