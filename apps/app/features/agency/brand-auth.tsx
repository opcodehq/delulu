"use client";

import { SignIn, SignUp } from "@delulu/auth";
import {
  type BrandPresentation,
  brandAccentForeground,
} from "@delulu/core/domain/brand";
import { BrandIdentity, BrandLinks } from "@/shell/brand-identity";
import { BrandScope } from "@/shell/providers/brand";

export type BrandAuthAction = "sign-in" | "sign-up";

export function BrandAuth({
  brand,
  action,
}: {
  readonly brand: BrandPresentation;
  readonly action: BrandAuthAction;
}) {
  const root = `/b/${brand.publicSlug}`;
  const signInUrl = root + "/sign-in";
  const signUpUrl = root + "/sign-up";
  const appearance = {
    variables: {
      colorPrimary: brand.accentColor,
      colorPrimaryForeground: brandAccentForeground(brand.accentColor),
    },
    elements: { rootBox: "w-full", cardBox: "w-full" },
  };
  return (
    <BrandScope brand={brand}>
      <main className="flex min-h-dvh items-center justify-center bg-background px-4 py-10 text-foreground">
        <section className="flex w-full min-w-0 max-w-md flex-col items-center gap-6">
          <BrandIdentity />
          <h1 className="w-full break-words text-center font-semibold text-2xl">
            {action === "sign-in" ? "Sign in to " : "Create an account with "}
            {brand.displayName}
          </h1>
          {action === "sign-in" ? (
            <SignIn
              appearance={appearance}
              forceRedirectUrl="/"
              path={signInUrl}
              routing="path"
              signUpForceRedirectUrl="/"
              signUpUrl={signUpUrl}
            />
          ) : (
            <SignUp
              appearance={appearance}
              forceRedirectUrl="/"
              path={signUpUrl}
              routing="path"
              signInForceRedirectUrl="/"
              signInUrl={signInUrl}
            />
          )}
          <BrandLinks />
        </section>
      </main>
    </BrandScope>
  );
}
