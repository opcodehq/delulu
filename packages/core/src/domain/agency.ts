import { Schema } from "effect";
import { BrandSlug, BrandSupportEmail, BrandUrl } from "./brand";

export const AgencyRole = Schema.Literals(["owner", "admin", "member"]);
export type AgencyRole = typeof AgencyRole.Type;
export const AgencyName = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(100),
  Schema.isPattern(/\S/)
);
export const BrandAccentColor = Schema.String.check(
  Schema.isPattern(/^#[0-9a-fA-F]{6}$/)
);

/** Public presentation fields only. Brand membership confers no workspace access. */
export const BrandView = Schema.Struct({
  id: Schema.String,
  agencyId: Schema.String,
  displayName: AgencyName,
  accentColor: BrandAccentColor,
  revision: Schema.Number,
  updatedAt: Schema.String,
  publicSlug: Schema.optional(BrandSlug),
  published: Schema.optional(Schema.Boolean),
  logoUrl: Schema.optional(Schema.NullOr(BrandUrl)),
  darkLogoUrl: Schema.optional(Schema.NullOr(BrandUrl)),
  supportUrl: Schema.optional(Schema.NullOr(BrandUrl)),
  privacyUrl: Schema.optional(Schema.NullOr(BrandUrl)),
  termsUrl: Schema.optional(Schema.NullOr(BrandUrl)),
  supportEmail: Schema.optional(Schema.NullOr(BrandSupportEmail)),
});
export type BrandView = typeof BrandView.Type;
export const AgencyView = Schema.Struct({
  id: Schema.String,
  name: AgencyName,
  role: AgencyRole,
  brand: BrandView,
});
export type AgencyView = typeof AgencyView.Type;
export const AgencyCreate = Schema.Struct({
  name: AgencyName,
  idempotencyKey: Schema.optional(
    Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(100))
  ),
});
export const BrandPatch = Schema.Struct({
  expectedRevision: Schema.Number.check(
    Schema.isInt(),
    Schema.isGreaterThanOrEqualTo(1)
  ),
  displayName: AgencyName,
  accentColor: BrandAccentColor,
  published: Schema.optional(Schema.Boolean),
  logoUrl: Schema.optional(Schema.NullOr(BrandUrl)),
  darkLogoUrl: Schema.optional(Schema.NullOr(BrandUrl)),
  supportUrl: Schema.optional(Schema.NullOr(BrandUrl)),
  privacyUrl: Schema.optional(Schema.NullOr(BrandUrl)),
  termsUrl: Schema.optional(Schema.NullOr(BrandUrl)),
  supportEmail: Schema.optional(Schema.NullOr(BrandSupportEmail)),
});
