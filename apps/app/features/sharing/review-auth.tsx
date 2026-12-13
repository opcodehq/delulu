"use client";
import { useAuth } from "@delulu/auth";
import type { BrandPresentation } from "@delulu/core/domain/brand";
import { useEffect, useRef, useState } from "react";
import { BrandAuth, type BrandAuthAction } from "@/features/agency/brand-auth";
import { AuthorizationShell } from "@/shell/navigation/authorization-shell";
import { pendingReview } from "./review-session";

export function ReviewAuth({
  brand,
  id,
  action,
}: {
  brand: BrandPresentation;
  id: string;
  action: BrandAuthAction;
}) {
  const { isLoaded, isSignedIn } = useAuth();
  const [valid, setValid] = useState<boolean>();
  const returning = useRef(false);
  useEffect(() => {
    if (!isLoaded || returning.current) {
      return;
    }
    const destination = pendingReview(brand, id, Boolean(isSignedIn));
    if (destination && isSignedIn) {
      returning.current = true;
      window.location.replace(destination);
      return;
    }
    setValid(!!destination);
  }, [brand, id, isLoaded, isSignedIn]);
  if (valid && isLoaded && !isSignedIn) {
    return <BrandAuth action={action} brand={brand} reviewId={id} />;
  }
  return (
    <AuthorizationShell>
      {valid === false ? (
        <p role="alert">Open the original review link again to continue.</p>
      ) : (
        <output>Checking review…</output>
      )}
    </AuthorizationShell>
  );
}
