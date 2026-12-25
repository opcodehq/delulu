import { Button } from "@delulu/design-system/components/ui/button";
import { cn } from "@delulu/design-system/lib/utils";
import { Icon } from "@delulu/design-system/providers/icon";
import {
  Activity01Icon,
  Add01Icon,
  File02Icon,
  KanbanIcon,
  ListViewIcon,
  Moon02Icon,
  Search01Icon,
  Settings01Icon,
  Sun03Icon,
} from "@delulu/icons";
import { useQuery } from "@tanstack/react-query";
import { useTheme } from "next-themes";
import type { ComponentProps } from "react";
import { Link, useLocation } from "wouter";
import { docsQuery } from "../lib/queries.ts";
import { useCreateDoc } from "../pages/doc.tsx";
import { WorkspaceMenu } from "./workspace-menu.tsx";

const isApple = /Mac|iP/.test(navigator.platform);

type IconType = ComponentProps<typeof Icon>["icon"];

const itemStyle =
  "flex h-7 w-full items-center gap-2 rounded-md px-2 text-left text-[0.8125rem] max-md:h-11 pointer-coarse:h-11 outline-none transition-colors hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50";

const NavLink = ({
  href,
  icon,
  label,
}: {
  href: string;
  icon: IconType;
  label: string;
}) => {
  const [path] = useLocation();
  const active = path === href;
  return (
    <Link
      aria-current={active ? "page" : undefined}
      className={cn(
        itemStyle,
        active
          ? "bg-secondary font-medium text-foreground"
          : "text-foreground/85 hover:text-foreground [&_svg]:text-muted-foreground"
      )}
      href={href}
    >
      <Icon icon={icon} size={16} />
      <span className="truncate">{label}</span>
    </Link>
  );
};

const Key = ({ children }: { children: string }) => (
  <kbd className="rounded-[0.25rem] bg-tray px-1 font-medium font-sans text-[0.6875rem] text-muted-foreground leading-4 max-md:hidden">
    {children}
  </kbd>
);

const POSITIONING = `## Who this is for

## What they believe today

## What I want them to believe

## Proof

## Words I use, and words I avoid
`;

export const Sidebar = ({
  onNew,
  onSearch,
}: {
  onNew: () => void;
  onSearch: () => void;
}) => {
  const docs = useQuery(docsQuery);
  const createDoc = useCreateDoc();
  const { resolvedTheme, setTheme } = useTheme();
  const dark = resolvedTheme === "dark";
  return (
    <nav aria-label="Main" className="flex h-full w-full flex-col bg-canvas">
      <div className="flex h-11 shrink-0 items-center gap-1 border-b pr-1.5 pl-2 max-md:h-14 max-md:pr-12">
        <WorkspaceMenu />
        <Button
          aria-label="New"
          onClick={onNew}
          size="icon"
          title="New content (C)"
        >
          <Icon icon={Add01Icon} size={16} />
        </Button>
      </div>
      <div className="space-y-px p-2">
        <button
          className="mb-2 flex h-[var(--control-height,2rem)] w-full items-center gap-2 rounded-md bg-card px-2 text-left text-[0.8125rem] text-muted-foreground shadow-card outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
          onClick={onSearch}
          type="button"
        >
          <Icon icon={Search01Icon} size={15} />
          <span className="flex-1">Search</span>
          <Key>{isApple ? "⌘" : "Ctrl"}</Key>
          <Key>K</Key>
        </button>
        <NavLink href="/" icon={KanbanIcon} label="Board" />
        <NavLink href="/content" icon={ListViewIcon} label="All content" />
        <NavLink href="/activity" icon={Activity01Icon} label="Activity" />
      </div>
      <div className="flex min-h-0 flex-1 flex-col px-2 pt-1">
        <div className="flex items-center pl-2">
          <h2 className="flex-1 font-medium text-muted-foreground text-xs">
            Docs
          </h2>
          <Button
            aria-label="New doc"
            className="text-muted-foreground"
            disabled={createDoc.isPending}
            onClick={() => createDoc.mutate({ title: "Untitled" })}
            size="icon-sm"
            variant="ghost"
          >
            <Icon icon={Add01Icon} size={14} />
          </Button>
        </div>
        <div className="min-h-0 flex-1 space-y-px overflow-y-auto">
          {docs.data?.map((doc) => (
            <NavLink
              href={`/docs/${doc.id}`}
              icon={File02Icon}
              key={doc.id}
              label={doc.title}
            />
          ))}
          {docs.data?.length === 0 && (
            <button
              className={cn(itemStyle, "text-muted-foreground")}
              onClick={() =>
                createDoc.mutate({ title: "Positioning", body: POSITIONING })
              }
              type="button"
            >
              <Icon icon={Add01Icon} size={16} />
              Write your positioning
            </button>
          )}
        </div>
      </div>
      <div className="flex items-center gap-1 border-t p-1.5">
        <div className="min-w-0 flex-1">
          <NavLink href="/settings" icon={Settings01Icon} label="Settings" />
        </div>
        <Button
          aria-label={dark ? "Use light theme" : "Use dark theme"}
          className="text-muted-foreground"
          onClick={() => setTheme(dark ? "light" : "dark")}
          size="icon"
          variant="ghost"
        >
          <Icon icon={dark ? Sun03Icon : Moon02Icon} size={16} />
        </Button>
      </div>
    </nav>
  );
};
