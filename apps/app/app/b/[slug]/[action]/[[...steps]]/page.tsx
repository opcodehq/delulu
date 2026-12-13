import { auth } from "@delulu/auth/server";
import { notFound, redirect } from "next/navigation";
import { BrandAuth } from "@/features/agency/brand-auth";
import { loadPublicBrand } from "@/features/agency/public-brand";
import { ReviewAuth } from "@/features/sharing/review-auth";
import { reviewRoot, reviewStep } from "@/features/sharing/review-session";
import { registrationEnabled } from "@/shell/registration";

export const dynamic = "force-dynamic";
export const metadata = { robots: { index: false, follow: false } };

export default async function BrandAuthPage({
  params,
}: {
  readonly params: Promise<{ slug: string; action: string; steps?: string[] }>;
}) {
  const { slug, action, steps } = await params;
  if (action === "review") {
    const review = reviewStep(steps);
    if (!review) {
      notFound();
    }
    const brand = await loadPublicBrand(slug);
    if (!brand) {
      notFound();
    }
    if (review.action === "sign-up" && !(await registrationEnabled())) {
      redirect(reviewRoot(brand, review.id) + "/sign-in?registration=disabled");
    }
    return <ReviewAuth brand={brand} key={review.id} {...review} />;
  }
  if (action !== "sign-in" && action !== "sign-up") {
    notFound();
  }
  const brand = await loadPublicBrand(slug);
  if (!brand) {
    notFound();
  }
  // The public page selects presentation only. Enter the ordinary membership
  // and onboarding flow, even if the incoming URL specified another redirect.
  if ((await auth()).userId) {
    redirect("/");
  }
  if (action === "sign-up" && !(await registrationEnabled())) {
    redirect(`/b/${brand.publicSlug}/sign-in?registration=disabled`);
  }
  return <BrandAuth action={action} brand={brand} />;
}
