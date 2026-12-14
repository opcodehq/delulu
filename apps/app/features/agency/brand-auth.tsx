"use client";

import { SignIn, SignUp } from "@delulu/auth";
import {
  type BrandPresentation,
  brandAccentForeground,
} from "@delulu/core/domain/brand";
import type { ReactNode } from "react";
import { reviewRoot } from "@/features/sharing/review-session";
import { BrandIdentity, BrandLinks } from "@/shell/brand-identity";
import { BrandScope } from "@/shell/providers/brand";

export type BrandAuthAction = "sign-in" | "sign-up";

export function BrandAuth({
  brand,
  action,
  reviewId,
}: {
  readonly brand: BrandPresentation;
  readonly action: BrandAuthAction;
  readonly reviewId?: string;
}) {
  const root = reviewId
    ? reviewRoot(brand, reviewId)
    : `/b/${brand.publicSlug}`;
  const signInUrl = root + "/sign-in";
  const destination = reviewId ? signInUrl : "/";
  const signUpUrl = root + "/sign-up";
  const appearance = {
    variables: {
      colorPrimary: brand.accentColor,
      colorPrimaryForeground: brandAccentForeground(brand.accentColor),
    },
    elements: { rootBox: "w-full", cardBox: "w-full" },
  };
  return (
    <BrandAuthFrame brand={brand}>
      <h1 className="w-full break-words text-center font-semibold text-2xl">
        {action === "sign-in" ? "Sign in to " : "Create an account with "}
        {brand.displayName}
      </h1>
      {action === "sign-in" ? (
        <SignIn
          appearance={appearance}
          forceRedirectUrl={destination}
          path={signInUrl}
          routing="path"
          signUpForceRedirectUrl={destination}
          signUpUrl={signUpUrl}
        />
      ) : (
        <SignUp
          appearance={appearance}
          forceRedirectUrl={destination}
          path={signUpUrl}
          routing="path"
          signInForceRedirectUrl={destination}
          signInUrl={signInUrl}
        />
      )}
    </BrandAuthFrame>
  );
}

export function BrandAuthFrame({
  brand,
  children,
}: {
  brand: BrandPresentation;
  children: ReactNode;
}) {
  return (
    <BrandScope brand={brand}>
      <main className="flex min-h-dvh items-center justify-center bg-background px-4 py-10 text-foreground">
        <section className="flex w-full min-w-0 max-w-md flex-col items-center gap-6">
          <BrandIdentity />
          {children}
          <BrandLinks />
        </section>
      </main>
    </BrandScope>
  );
}
