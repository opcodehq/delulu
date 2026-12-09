import type { BrandPresentation } from "@delulu/core/domain/brand";
import { useEffect, useState } from "react";
import { BrandEntry } from "@/features/agency/brand-entry";
import { loadPublicBrand } from "@/features/agency/public-brand";

/** The fixture replaces Next server loading with the same public loader. */
export function PublicBrandPreview({ slug }: { readonly slug: string }) {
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
  return brand ? <BrandEntry brand={brand} /> : <h1>Brand page not found</h1>;
}
