import { Schema } from "effect";

// Keep the central path parameter within the API router's 100-character limit.
// The Worker checks the snapshot, and the API recomputes it for HMAC validation.
export const reviewAliasPattern =
  /^r1\.(share_link_[A-Za-z0-9_-]{12})\.[a-f0-9]{64}$/;
export const reviewPathPattern = /^\/review\/r1\.([a-f0-9]{64})\.(.+)$/;

const numericHostname = /^[\d.]+$/;

/** Public links are rendered by the browser; servers never fetch these URLs. */
export const BrandUrl = Schema.String.check(
  Schema.isMaxLength(2048),
  Schema.makeFilter((value) => {
    try {
      const url = new URL(value);
      return (
        url.protocol === "https:" &&
        !url.username &&
        !url.password &&
        !url.port &&
        url.hostname.includes(".") &&
        !url.hostname.endsWith(".localhost") &&
        !url.hostname.endsWith(".local") &&
        !numericHostname.test(url.hostname) &&
        !url.hostname.includes(":")
      );
    } catch {
      return false;
    }
  })
);

/** Reply address for an agency's client email; never used as the sender. */
export const BrandSupportEmail = Schema.String.check(
  Schema.isMaxLength(254),
  Schema.isPattern(/^[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/)
);

export const BrandSlug = Schema.String.check(
  Schema.isPattern(/^brand-[a-f0-9]{24}$/)
);
export const BrandPresentation = Schema.Struct({
  id: Schema.String,
  publicSlug: BrandSlug,
  displayName: Schema.String,
  accentColor: Schema.String.check(Schema.isPattern(/^#[0-9a-fA-F]{6}$/)),
  logoUrl: Schema.NullOr(BrandUrl),
  darkLogoUrl: Schema.NullOr(BrandUrl),
  supportUrl: Schema.NullOr(BrandUrl),
  privacyUrl: Schema.NullOr(BrandUrl),
  termsUrl: Schema.NullOr(BrandUrl),
  revision: Schema.Number,
});
export type BrandPresentation = typeof BrandPresentation.Type;

/** Choose the text color with the higher WCAG contrast against the accent. */
export const brandAccentForeground = (
  accent: string
): "#000000" | "#ffffff" => {
  const channels = [1, 3, 5].map((offset) => {
    const value = Number.parseInt(accent.slice(offset, offset + 2), 16) / 255;
    return value <= 0.040_45 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  const luminance =
    0.2126 * channels[0]! + 0.7152 * channels[1]! + 0.0722 * channels[2]!;
  return (luminance + 0.05) / 0.05 >= 1.05 / (luminance + 0.05)
    ? "#000000"
    : "#ffffff";
};
