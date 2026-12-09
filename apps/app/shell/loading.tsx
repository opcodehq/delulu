"use client";

import { LogoLoader } from "@delulu/design-system/components/logo-loader";
import { BrandIdentity } from "@/shell/brand-identity";
import { useBrand } from "@/shell/providers/brand";

export function PageLoading({
  label = "Loading workspace",
}: {
  label?: string;
}) {
  const brand = useBrand();
  return (
    <div className="flex min-h-64 flex-1 items-center justify-center p-8">
      {brand ? (
        <output aria-label={label} className="flex flex-col items-center gap-3">
          <BrandIdentity />
          <span className="text-muted-foreground text-sm">{label}</span>
        </output>
      ) : (
        <LogoLoader className="text-primary" label={label} />
      )}
    </div>
  );
}
