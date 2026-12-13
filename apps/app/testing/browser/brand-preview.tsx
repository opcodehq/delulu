import type { BrandPresentation } from "@delulu/core/domain/brand";
import { useEffect, useState } from "react";
import { BrandAuth } from "@/features/agency/brand-auth";
import { BrandEntry } from "@/features/agency/brand-entry";
import { loadPublicBrand } from "@/features/agency/public-brand";
import { ReviewAuth } from "@/features/sharing/review-auth";
import { reviewStep } from "@/features/sharing/review-session";

/** The fixture replaces Next server loading with the same public loader. */
export function PublicBrandPreview({ path }: { readonly path: string }) {
  const [slug, action, ...steps] = path.split("/");
  const [brand, setBrand] = useState<BrandPresentation | null | undefined>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    setBrand(undefined);
    setFailed(false);
    loadPublicBrand(slug).then(
      (value) => {
        if (active) {
          setBrand(value);
        }
      },
      () => {
        if (active) {
          setFailed(true);
        }
      }
    );
    return () => {
      active = false;
    };
  }, [slug]);
  if (failed) {
    return <p role="alert">Could not load brand page.</p>;
  }
  if (brand === undefined) {
    return <output>Loading brand page…</output>;
  }
  const review = action === "review" ? reviewStep(steps) : null;
  if (brand && review) {
    return <ReviewAuth brand={brand} {...review} />;
  }
  if (brand && (action === "sign-in" || action === "sign-up")) {
    return <BrandAuth action={action} brand={brand} />;
  }
  return brand && !action ? (
    <BrandEntry brand={brand} />
  ) : (
    <h1>Brand page not found</h1>
  );
}
