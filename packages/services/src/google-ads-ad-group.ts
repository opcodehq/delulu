import type { GoogleSearchAdGroup } from "@delulu/contracts/google-advertising";
import { Effect, Schema } from "effect";
import {
  type GoogleAdsCredentials,
  type GoogleAdsRoute,
  googleAdsFailure,
  googleAdsId,
  googlePage,
  searchGoogleAds,
} from "./google-ads";

export const noRedirects = {
  trackingUrlTemplate: Schema.optional(Schema.Literal("")),
  finalUrlSuffix: Schema.optional(Schema.Literal("")),
};
const noUrls = Schema.optional(
  Schema.Array(Schema.String).check(Schema.isMaxLength(0))
);
const adText = Schema.Struct({
  text: Schema.NonEmptyString,
  pinnedField: Schema.optional(Schema.Literal("UNSPECIFIED")),
});
const responsive = Schema.Struct({
  headlines: Schema.Array(adText),
  descriptions: Schema.Array(adText),
  path1: Schema.optional(Schema.Literal("")),
  path2: Schema.optional(Schema.Literal("")),
});

function sameCopy(
  actual: readonly { text: string }[],
  expected: readonly string[]
) {
  const remaining = new Set(expected);
  return (
    actual.length === expected.length &&
    actual.every((item) => remaining.delete(item.text))
  );
}

// Inspect every non-removed child. Querying just the expected IDs would miss
// a second ad, a bid override or additional targeting added outside Delulu.
export const confirmAdGroup = Effect.fnUntraced(function* (
  credentials: GoogleAdsCredentials,
  route: GoogleAdsRoute,
  campaignId: string,
  group: typeof GoogleSearchAdGroup.Type
) {
  const campaign = Schema.Struct({ id: Schema.Literal(campaignId) });
  const groups = yield* searchGoogleAds(
    credentials,
    route,
    googlePage(
      Schema.Struct({
        campaign,
        adGroup: Schema.Struct({
          id: googleAdsId,
          name: Schema.Literal(group.name),
          type: Schema.Literal("SEARCH_STANDARD"),
          status: Schema.Literal("ENABLED"),
          cpcBidMicros: Schema.Literal(group.cpcBidMicros),
          ...noRedirects,
        }),
      })
    ),
    `SELECT campaign.id, ad_group.id, ad_group.name, ad_group.type, ad_group.status, ad_group.cpc_bid_micros,
 ad_group.tracking_url_template, ad_group.final_url_suffix FROM ad_group WHERE campaign.id = ${campaignId} AND ad_group.status != 'REMOVED' LIMIT 2`
  );
  const groupId = groups.results?.[0]?.adGroup.id;
  if (!groupId || groups.results?.length !== 1 || groups.nextPageToken) {
    return yield* googleAdsFailure("uncertain");
  }
  const adGroup = Schema.Struct({ id: Schema.Literal(groupId) });
  const keywords = yield* searchGoogleAds(
    credentials,
    route,
    googlePage(
      Schema.Struct({
        campaign,
        adGroup,
        adGroupCriterion: Schema.Struct({
          status: Schema.Literal("ENABLED"),
          type: Schema.Literal("KEYWORD"),
          negative: Schema.Literal(false),
          effectiveCpcBidMicros: Schema.Literal(group.cpcBidMicros),
          keyword: Schema.Struct({
            text: Schema.NonEmptyString,
            matchType: Schema.Literals(["EXACT", "PHRASE", "BROAD"]),
          }),
          finalUrls: noUrls,
          finalMobileUrls: noUrls,
          ...noRedirects,
        }),
      })
    ),
    `SELECT campaign.id, ad_group.id, ad_group_criterion.status, ad_group_criterion.type, ad_group_criterion.negative,
 ad_group_criterion.effective_cpc_bid_micros, ad_group_criterion.keyword.text, ad_group_criterion.keyword.match_type,
 ad_group_criterion.final_urls, ad_group_criterion.final_mobile_urls, ad_group_criterion.tracking_url_template,
 ad_group_criterion.final_url_suffix FROM ad_group_criterion WHERE campaign.id = ${campaignId}
 AND ad_group.id = ${groupId} AND ad_group_criterion.status != 'REMOVED' LIMIT 101`
  );
  const expected = new Set(
    group.keywords.map(({ text, matchType }) => matchType + ":" + text)
  );
  if (keywords.nextPageToken || keywords.results?.length !== expected.size) {
    return yield* googleAdsFailure("uncertain");
  }
  for (const row of keywords.results) {
    const { matchType, text } = row.adGroupCriterion.keyword;
    if (!expected.delete(matchType + ":" + text)) {
      return yield* googleAdsFailure("uncertain");
    }
  }
  const ads = yield* searchGoogleAds(
    credentials,
    route,
    googlePage(
      Schema.Struct({
        campaign,
        adGroup,
        adGroupAd: Schema.Struct({
          status: Schema.Literal("ENABLED"),
          ad: Schema.Struct({
            type: Schema.Literal("RESPONSIVE_SEARCH_AD"),
            finalUrls: Schema.Tuple([Schema.Literal(group.finalUrl)]),
            finalMobileUrls: noUrls,
            ...noRedirects,
            responsiveSearchAd: responsive,
          }),
        }),
      })
    ),
    `SELECT campaign.id, ad_group.id, ad_group_ad.status, ad_group_ad.ad.type, ad_group_ad.ad.final_urls,
 ad_group_ad.ad.final_mobile_urls, ad_group_ad.ad.tracking_url_template, ad_group_ad.ad.final_url_suffix,
 ad_group_ad.ad.responsive_search_ad.headlines, ad_group_ad.ad.responsive_search_ad.descriptions,
 ad_group_ad.ad.responsive_search_ad.path1, ad_group_ad.ad.responsive_search_ad.path2
 FROM ad_group_ad WHERE campaign.id = ${campaignId} AND ad_group.id = ${groupId} AND ad_group_ad.status != 'REMOVED' LIMIT 2`
  );
  const ad = ads.results?.[0]?.adGroupAd.ad.responsiveSearchAd;
  if (
    !ad ||
    ads.results?.length !== 1 ||
    ads.nextPageToken ||
    !sameCopy(ad.headlines, group.headlines) ||
    !sameCopy(ad.descriptions, group.descriptions)
  ) {
    return yield* googleAdsFailure("uncertain");
  }
});
