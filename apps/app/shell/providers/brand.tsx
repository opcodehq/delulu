"use client";

import type { BrandPresentation } from "@delulu/core/domain/brand";
import { brandAccentForeground } from "@delulu/core/domain/brand";
import { Button } from "@delulu/design-system/components/ui/button";
import { PortalContainerProvider } from "@delulu/design-system/providers/portal-container";
import { usePathname } from "next/navigation";
import {
  type CSSProperties,
  createContext,
  type ReactNode,
  useContext,
  useEffect,
} from "react";
import { OrganizationSwitcher } from "@/shell/navigation/organization-switcher";
import { isAgencyRoute } from "@/shell/navigation/route-content-key";
import { useApiClient } from "@/shell/providers/api-client";
import { useWorkspaceSelection } from "@/shell/providers/workspace";
import { useResourceAtom } from "@/shell/state/resources";

const BrandContext = createContext<BrandPresentation | null>(null);
export const useBrand = () => useContext(BrandContext);

export const brandThemeStyle = (
  brand: BrandPresentation | null
): CSSProperties | undefined =>
  brand
    ? ({
        "--primary": brand.accentColor,
        "--primary-foreground": brandAccentForeground(brand.accentColor),
        "--sidebar-primary": brand.accentColor,
        "--sidebar-primary-foreground": brandAccentForeground(
          brand.accentColor
        ),
        "--ring": brand.accentColor,
      } as CSSProperties)
    : undefined;

export function BrandScope({
  brand,
  children,
}: {
  readonly brand: BrandPresentation | null;
  readonly children: ReactNode;
}) {
  useEffect(() => {
    if (!brand) {
      return;
    }
    const previous = document.title;
    document.title = brand.displayName;
    return () => {
      document.title = previous;
    };
  }, [brand]);
  return (
    <BrandContext.Provider value={brand}>
      <div
        className="contents"
        data-brand-id={brand?.id ?? "default"}
        style={brandThemeStyle(brand)}
      >
        {brand ? (
          <PortalContainerProvider>{children}</PortalContainerProvider>
        ) : (
          children
        )}
      </div>
    </BrandContext.Provider>
  );
}

function SelectedWorkspaceBrand({
  workspaceId,
  children,
}: {
  readonly workspaceId: string;
  readonly children: ReactNode;
}) {
  const { resources } = useApiClient();
  const resource = resources.brands.workspace(workspaceId);
  const brand = useResourceAtom({
    ...resource,
    queryKey: resource.queryKey!,
    suspense: false,
    throwOnError: false,
    retry: 0,
  });
  if (brand.error) {
    return (
      <main
        className="flex min-h-screen flex-col items-center justify-center gap-4 p-6"
        role="alert"
      >
        <p>Could not load workspace appearance.</p>
        <Button className="min-h-11" onClick={() => brand.refetch()}>
          Retry appearance
        </Button>
        <div className="w-full max-w-xs">
          <OrganizationSwitcher />
        </div>
      </main>
    );
  }
  if (brand.data === undefined) {
    return (
      <main className="flex min-h-screen flex-col items-center justify-center gap-4 p-6">
        <output>Preparing workspace appearance…</output>
        <div className="w-full max-w-xs">
          <OrganizationSwitcher />
        </div>
      </main>
    );
  }
  return <BrandScope brand={brand.data}>{children}</BrandScope>;
}

export function WorkspaceBrandProvider({
  children,
}: {
  readonly children: ReactNode;
}) {
  const { workspace } = useWorkspaceSelection();
  const pathname = usePathname();
  return workspace?.agencyId && !isAgencyRoute(pathname) ? (
    <SelectedWorkspaceBrand
      key={workspace.workspaceId}
      workspaceId={workspace.workspaceId}
    >
      {children}
    </SelectedWorkspaceBrand>
  ) : (
    <BrandScope brand={null}>{children}</BrandScope>
  );
}
