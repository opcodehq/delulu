"use client";
import { useAuth } from "@delulu/auth";
import type { BrandPresentation } from "@delulu/core/domain/brand";
import { useEffect, useRef, useState } from "react";
import {
  BrandAuth,
  type BrandAuthAction,
  BrandAuthFrame,
} from "@/features/agency/brand-auth";
import { watchDeadline } from "@/shared/deadline";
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
    const pending = pendingReview(brand, id, Boolean(isSignedIn));
    if (pending?.destination) {
      returning.current = true;
      window.location.replace(pending.destination);
      return;
    }
    setValid(!!pending);
    if (pending) {
      return watchDeadline(pending.expiresAt, () => {
        if (!pendingReview(brand, id, false)) {
          setValid(false);
        }
      });
    }
  }, [brand, id, isLoaded, isSignedIn]);
  if (valid && isLoaded && !isSignedIn) {
    return <BrandAuth action={action} brand={brand} reviewId={id} />;
  }
  return (
    <BrandAuthFrame brand={brand}>
      {valid === false ? (
        <div className="space-y-2 text-center">
          <h1 className="font-semibold text-2xl">Review session unavailable</h1>
          <p role="alert">Open the original review link again to continue.</p>
        </div>
      ) : (
        <output>Checking review…</output>
      )}
    </BrandAuthFrame>
  );
}
