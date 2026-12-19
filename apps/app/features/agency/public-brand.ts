import { BrandPresentation, BrandSlug } from "@delulu/core/domain/brand";
import { Schema } from "effect";
import { resolveApiBaseUrl } from "@/shell/public-api-client";

export async function loadPublicBrand(slug: string) {
  if (!Schema.is(BrandSlug)(slug)) {
    return null;
  }
  const response = await fetch(
    `${resolveApiBaseUrl()}/v1/brands/${encodeURIComponent(slug)}`,
    { cache: "no-store", redirect: "manual" }
  );
  if (response.status === 404) {
    return null;
  }
  if (!response.ok) {
    throw new Error("Could not load brand page");
  }
  const brand = await Schema.decodeUnknownPromise(BrandPresentation)(
    await response.json()
  );
  if (brand.publicSlug !== slug) {
    throw new Error("Could not load brand page");
  }
  return brand;
}
