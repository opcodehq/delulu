"use client";

import {
  Calendar,
  Draft,
  Home,
  Network,
  Pencil,
} from "@delulu/design-system/icons";
import { cn } from "@delulu/design-system/lib/utils";
import { usePathname } from "next/navigation";
import { canShowComposer, canShowNavigation } from "@/shell/navigation/access";
import { AppLink as Link } from "@/shell/navigation/app-link";
import { usePendingHref } from "@/shell/navigation/route-transition";
import { useWorkspaceSelection } from "@/shell/providers/workspace";

export function MobileBottomTabs() {
  const { workspace } = useWorkspaceSelection();
  const currentPathname = usePathname();
  const pendingHref = usePendingHref();
  const pathname = pendingHref?.split("?")[0] ?? currentPathname;

  const tabs = (
    workspace?.role === "approver"
      ? [
          { title: "Posts", url: "/posts", icon: Draft, isPrimary: false },
          {
            title: "Calendar",
            url: "/calendar",
            icon: Calendar,
            isPrimary: false,
          },
        ]
      : [
          {
            title: "Home",
            url: "/",
            icon: Home,
          },
          {
            title: "Posts",
            url: "/posts",
            icon: Draft,
          },
          {
            title: "Create",
            url: "/post",
            icon: Pencil,
            isPrimary: true,
          },
          {
            title: "Accounts",
            url: "/socials",
            icon: Network,
          },
        ]
  ).filter(
    (tab) =>
      canShowNavigation(workspace?.role, tab.url) &&
      (!tab.isPrimary || canShowComposer(workspace?.role))
  );

  return (
    <div className="fixed right-0 bottom-0 left-0 z-50 flex h-auto items-center justify-between border-t bg-background px-4 py-2 pb-[env(safe-area-inset-bottom)] shadow-[0_-1px_3px_rgba(0,0,0,0.05)] md:hidden">
      {tabs.map((item) => {
        const isActive =
          pathname === item.url ||
          (item.url !== "/" && pathname?.startsWith(item.url));

        if (item.isPrimary) {
          return (
            <Link
              className="relative flex h-11 w-11 items-center justify-center rounded-lg bg-primary text-primary-foreground shadow-lg transition-transform active:scale-95"
              href={item.url}
              key={item.url}
            >
              <item.icon className="h-6 w-6" />
              <span className="sr-only">{item.title}</span>
            </Link>
          );
        }

        return (
          <Link
            className={cn(
              "flex min-h-11 min-w-11 flex-col items-center justify-center gap-1 font-medium text-xs transition-colors",
              isActive
                ? "text-primary"
                : "text-muted-foreground hover:text-primary"
            )}
            href={item.url}
            key={item.url}
          >
            <item.icon className="h-5 w-5" />
            <span>{item.title}</span>
          </Link>
        );
      })}
    </div>
  );
}
