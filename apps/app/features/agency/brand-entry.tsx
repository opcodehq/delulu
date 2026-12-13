"use client";

import type { BrandPresentation } from "@delulu/core/domain/brand";
import { Button } from "@delulu/design-system/components/ui/button";
import Link from "next/link";
import { BrandIdentity, BrandLinks } from "@/shell/brand-identity";
import { BrandScope } from "@/shell/providers/brand";

export function BrandEntry({ brand }: { readonly brand: BrandPresentation }) {
  return (
    <BrandScope brand={brand}>
      <main className="flex min-h-screen flex-col items-center justify-center gap-8 bg-background p-6 text-foreground">
        <section className="w-full max-w-md space-y-6 rounded-xl border bg-card p-6 shadow-sm">
          <BrandIdentity />
          <div className="space-y-2">
            <h1 className="break-words font-semibold text-2xl">
              Welcome to {brand.displayName}
            </h1>
            <p className="text-muted-foreground">
              Sign in to access your workspaces and plan your content.
            </p>
          </div>
          <Button asChild className="min-h-11 w-full">
            <Link href={`/b/${brand.publicSlug}/sign-in`} prefetch={false}>
              Sign in
            </Link>
          </Button>
          <BrandLinks />
        </section>
      </main>
    </BrandScope>
  );
}
