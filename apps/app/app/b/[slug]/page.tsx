import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { cache } from "react";
import { BrandEntry } from "@/features/agency/brand-entry";
import { loadPublicBrand } from "@/features/agency/public-brand";

export const dynamic = "force-dynamic";
const getBrand = cache(loadPublicBrand);
interface PageProperties {
  readonly params: Promise<{ readonly slug: string }>;
}

export async function generateMetadata({
  params,
}: PageProperties): Promise<Metadata> {
  const brand = await getBrand((await params).slug);
  return {
    title: brand ? `Welcome | ${brand.displayName}` : "Page not found",
    applicationName: brand?.displayName,
    robots: { index: false, follow: false },
    openGraph: brand
      ? { title: brand.displayName, siteName: brand.displayName }
      : undefined,
  };
}

export default async function Page({ params }: PageProperties) {
  const brand = await getBrand((await params).slug);
  if (!brand) {
    notFound();
  }
  return <BrandEntry brand={brand} />;
}
