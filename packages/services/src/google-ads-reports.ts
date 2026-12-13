import {
  AdvertisingCount,
  AdvertisingDay,
} from "@delulu/core/domain/advertising";
import { Effect, Schema } from "effect";
import {
  type GoogleAdsCredentials,
  type GoogleAdsRoute,
  googleAdsFailure,
  googleAdsId,
  googlePage,
  googlePageToken,
  readGoogleAdsPage,
} from "./google-ads";

export const reportQuery = Schema.Struct({
  level: Schema.Literals(["account", "campaign", "adGroup", "ad"]),
  since: AdvertisingDay,
  until: AdvertisingDay,
  pageToken: Schema.optional(googlePageToken),
}).check(Schema.makeFilter((r) => r.since <= r.until));
const dimensions = {
  account: { table: "customer", fields: [] },
  campaign: { table: "campaign", fields: ["campaign.id", "campaign.name"] },
  adGroup: {
    table: "ad_group",
    fields: ["campaign.id", "ad_group.id", "ad_group.name"],
  },
  ad: {
    table: "ad_group_ad",
    fields: [
      "campaign.id",
      "ad_group.id",
      "ad_group_ad.ad.id",
      "ad_group_ad.ad.name",
      "ad_group_ad.ad.type",
    ],
  },
};
const entity = Schema.Struct({
  id: googleAdsId,
  name: Schema.optional(Schema.String),
});
const ad = Schema.Struct({ ...entity.fields, type: Schema.NonEmptyString });
const reportPage = googlePage(
  Schema.Struct({
    customer: Schema.Struct({ id: googleAdsId, currencyCode: Schema.String }),
    campaign: Schema.optional(entity),
    adGroup: Schema.optional(entity),
    adGroupAd: Schema.optional(Schema.Struct({ ad })),
    metrics: Schema.optional(
      Schema.Struct({
        costMicros: Schema.optional(AdvertisingCount),
        clicks: Schema.optional(AdvertisingCount),
        impressions: Schema.optional(AdvertisingCount),
      })
    ),
  })
);
const assetPage = googlePage(
  Schema.Struct({
    asset: Schema.Struct({ ...ad.fields, resourceName: Schema.String }),
  })
);
function spend(micros: string | null) {
  if (micros === null) {
    return null;
  }
  const padded = micros.padStart(7, "0");
  return padded.slice(0, -6) + "." + padded.slice(-6);
}

export const googleAdsReport = Effect.fn("GoogleAds.report")(function* (
  credentials: GoogleAdsCredentials,
  route: GoogleAdsRoute,
  input: typeof reportQuery.Type
) {
  if (!Schema.is(reportQuery)(input)) {
    return yield* googleAdsFailure("invalid");
  }
  const { level, since, until, pageToken } = input;
  const { table, fields } = dimensions[level];
  const select = [
    "customer.id",
    "customer.currency_code",
    ...fields,
    "metrics.cost_micros",
    "metrics.clicks",
    "metrics.impressions",
  ];
  const query =
    "SELECT " +
    select.join(", ") +
    " FROM " +
    table +
    " WHERE segments.date BETWEEN '" +
    since +
    "' AND '" +
    until +
    "'";
  const { account, page } = yield* readGoogleAdsPage(
    credentials,
    route,
    reportPage,
    query,
    pageToken
  );
  if (
    page.nextPageToken &&
    (page.nextPageToken === pageToken || level === "account")
  ) {
    return yield* googleAdsFailure("invalid");
  }
  const seen = new Set<string>();
  const rows = [];
  for (const {
    customer,
    campaign,
    adGroup,
    adGroupAd,
    metrics,
  } of page.results ?? []) {
    const item = adGroupAd?.ad;
    if (
      customer.id !== account.customerId ||
      customer.currencyCode !== account.currency ||
      Boolean(campaign) !== (level !== "account") ||
      Boolean(adGroup) !== (level === "adGroup" || level === "ad") ||
      Boolean(item) !== (level === "ad")
    ) {
      return yield* googleAdsFailure("invalid");
    }
    const key = item
      ? adGroup?.id + "/" + item.id
      : (adGroup?.id ?? campaign?.id ?? customer.id);
    if (seen.has(key)) {
      return yield* googleAdsFailure("invalid");
    }
    seen.add(key);
    const costMicros = metrics?.costMicros ?? null;
    rows.push({
      campaignId: campaign?.id ?? null,
      campaignName: campaign?.name ?? null,
      adGroupId: adGroup?.id ?? null,
      adGroupName: adGroup?.name ?? null,
      adId: item?.id ?? null,
      adName: item?.name ?? null,
      adType: item?.type ?? null,
      costMicros,
      spend: spend(costMicros),
      clicks: metrics?.clicks ?? null,
      impressions: metrics?.impressions ?? null,
    });
  }
  return {
    account,
    level,
    since,
    until,
    rows,
    nextPageToken: page.nextPageToken ?? null,
    fetchedAt: Date.now(),
  };
});

export const googleAdsAssets = Effect.fn("GoogleAds.assets")(function* (
  credentials: GoogleAdsCredentials,
  route: GoogleAdsRoute,
  after?: string
) {
  if (after !== undefined && !Schema.is(googlePageToken)(after)) {
    return yield* googleAdsFailure("invalid");
  }
  const query =
    "SELECT asset.resource_name, asset.id, asset.name, asset.type FROM asset ORDER BY asset.id";
  const { account, page } = yield* readGoogleAdsPage(
    credentials,
    route,
    assetPage,
    query,
    after
  );
  if (page.nextPageToken && page.nextPageToken === after) {
    return yield* googleAdsFailure("invalid");
  }
  const seen = new Set<string>();
  const assets = [];
  for (const { asset } of page.results ?? []) {
    if (
      seen.has(asset.id) ||
      asset.resourceName !==
        "customers/" + account.customerId + "/assets/" + asset.id
    ) {
      return yield* googleAdsFailure("invalid");
    }
    seen.add(asset.id);
    assets.push({ id: asset.id, name: asset.name ?? null, type: asset.type });
  }
  return {
    account,
    assets,
    nextPageToken: page.nextPageToken ?? null,
    fetchedAt: Date.now(),
  };
});
