import type { BrandPresentation } from "@delulu/core/domain/brand";

export interface BrandPresentationRow {
  readonly id: string;
  readonly publicSlug: string;
  readonly displayName: string;
  readonly accentColor: string;
  readonly logoUrl: string | null;
  readonly darkLogoUrl: string | null;
  readonly supportUrl: string | null;
  readonly privacyUrl: string | null;
  readonly termsUrl: string | null;
  readonly revision: number;
}

export const toBrandPresentation = (
  row: BrandPresentationRow
): BrandPresentation => ({
  id: row.id,
  publicSlug: row.publicSlug,
  displayName: row.displayName,
  accentColor: row.accentColor,
  logoUrl: row.logoUrl,
  darkLogoUrl: row.darkLogoUrl,
  supportUrl: row.supportUrl,
  privacyUrl: row.privacyUrl,
  termsUrl: row.termsUrl,
  revision: row.revision,
});
