import {
  AdvertisingCount,
  googleReportRange,
  GoogleCustomerId as id,
} from "@delulu/core/domain/advertising";
import { Schema } from "effect";
import { HttpApi, HttpApiEndpoint, HttpApiGroup } from "effect/http-api";
import {
  AdvertisingCallback,
  AdvertisingStart,
  common,
  cursor,
  AdvertisingProof as proof,
  AdvertisingAttemptId as uuid,
} from "./advertising";
import { Authentication } from "./middleware";

export const GoogleAdsRoute = Schema.Struct({
  customerId: id,
  loginCustomerId: Schema.NullOr(id),
});
const selection = { customerId: id, grantId: uuid };
export const GoogleAdsReceipt = Schema.Struct({
  ...GoogleAdsRoute.fields,
  grantId: uuid,
});
export const GoogleAdsCompleted = Schema.Struct({
  phase: Schema.Literal("completed"),
  receipt: GoogleAdsReceipt,
});
export const GoogleAdsStatus = Schema.Union([
  Schema.Struct({
    phase: Schema.Literals([
      "pending",
      "issuing",
      "selecting",
      "cancelled",
      "expired",
      "uncertain",
    ]),
  }),
  GoogleAdsCompleted,
]);
const label = Schema.NullOr(Schema.String);
const identity = {
  ...GoogleAdsRoute.fields,
  name: label,
  currency: Schema.NonEmptyString,
  timeZone: Schema.NonEmptyString,
  testAccount: Schema.Boolean,
};
export const GoogleAdsAccount = Schema.Struct({
  ...identity,
  manager: Schema.Boolean,
  status: Schema.NonEmptyString,
});
export const GoogleAdsClients = Schema.Struct({
  accounts: Schema.Array(
    Schema.Struct({ ...GoogleAdsAccount.fields, level: id })
  ).check(Schema.isMaxLength(10_000)),
  nextCursor: Schema.NullOr(cursor),
});
export const GoogleAdsLinked = Schema.Struct({
  accounts: Schema.Array(
    Schema.Struct({
      ...identity,
      grantId: uuid,
      refreshExpiresAt: label,
      access: Schema.Literals(["connected", "retired", "expired"]),
    })
  ).check(Schema.isMaxLength(25)),
  nextCursor: Schema.NullOr(id),
});
const page = {
  account: GoogleAdsAccount,
  fetchedAt: Schema.Int,
  nextCursor: Schema.NullOr(cursor),
};
export const GoogleAdsAssets = Schema.Struct({
  ...page,
  assets: Schema.Array(
    Schema.Struct({ id, name: label, type: Schema.NonEmptyString })
  ).check(Schema.isMaxLength(10_000)),
});
const count = Schema.NullOr(AdvertisingCount);
export const GoogleAdsReport = Schema.Struct({
  ...page,
  ...googleReportRange,
  rows: Schema.Array(
    Schema.Struct({
      campaignId: Schema.NullOr(id),
      campaignName: label,
      adGroupId: Schema.NullOr(id),
      adGroupName: label,
      adId: Schema.NullOr(id),
      adName: label,
      adType: label,
      costMicros: count,
      spend: Schema.NullOr(
        Schema.String.check(Schema.isPattern(/^(?:0|[1-9][0-9]*)\.[0-9]{6}$/))
      ),
      clicks: count,
      impressions: count,
    })
  ).check(Schema.isMaxLength(10_000)),
});
const request = { ...selection, cursor: Schema.optional(cursor) };
const report = Schema.Struct({ ...request, ...googleReportRange }).check(
  Schema.makeFilter((q) => q.since <= q.until)
);
const root = { ...proof.fields, rootId: id };
const group = HttpApiGroup.make("googleAds")
  .add(
    HttpApiEndpoint.post("start", "/start", {
      ...common,
      payload: Schema.Struct({}),
      success: AdvertisingStart,
    }),
    HttpApiEndpoint.post("callback", "/callback", {
      ...common,
      payload: AdvertisingCallback,
      success: GoogleAdsStatus,
    }),
    HttpApiEndpoint.post("status", "/status", {
      ...common,
      payload: proof,
      success: GoogleAdsStatus,
    }),
    HttpApiEndpoint.post("cancel", "/cancel", {
      ...common,
      payload: proof,
      success: Schema.Struct({ phase: Schema.Literal("cancelled") }),
    }),
    HttpApiEndpoint.post("roots", "/roots", {
      ...common,
      payload: proof,
      success: Schema.Array(id),
    }),
    HttpApiEndpoint.post("inspect", "/inspect", {
      ...common,
      payload: Schema.Struct(root),
      success: GoogleAdsAccount,
    }),
    HttpApiEndpoint.post("clients", "/clients", {
      ...common,
      payload: Schema.Struct({ ...root, cursor: Schema.optional(cursor) }),
      success: GoogleAdsClients,
    }),
    HttpApiEndpoint.post("complete", "/complete", {
      ...common,
      payload: Schema.Struct({ ...proof.fields, ...GoogleAdsRoute.fields }),
      success: GoogleAdsCompleted,
    }),
    HttpApiEndpoint.post("linked", "/linked", {
      ...common,
      payload: Schema.Struct({ after: Schema.optional(id) }),
      success: GoogleAdsLinked,
    }),
    HttpApiEndpoint.post("disconnect", "/disconnect", {
      ...common,
      payload: Schema.Struct(selection),
      success: Schema.Struct({ disconnected: Schema.Boolean }),
    }),
    HttpApiEndpoint.post("report", "/report", {
      ...common,
      payload: report,
      success: GoogleAdsReport,
    }),
    HttpApiEndpoint.post("assets", "/assets", {
      ...common,
      payload: Schema.Struct(request),
      success: GoogleAdsAssets,
    })
  )
  .annotate(HttpApi.PayloadParseOptions, { onExcessProperty: "error" })
  .annotate(HttpApi.RedactedNames, {
    query: ["code", "proof", "state", "cursor"],
  })
  .middleware(Authentication)
  .prefix("/v1/workspaces/:workspaceId/advertising/google");
// Mounted only by the private review harness until the migration is approved.
export const GoogleConsentApi = HttpApi.make("googleConsent").add(group);
