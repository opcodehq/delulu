import { Effect, Schema } from "effect";
import {
  type GoogleAdsCredentials,
  googleAdsFailure,
  googleAdsId,
  googlePage,
  resourceId,
  searchGoogleAds,
} from "./google-ads";
import { confirmAdGroup, noRedirects } from "./google-ads-ad-group";
import type { SearchPlan } from "./google-ads-campaign";

const criteria = googlePage(
  Schema.Struct({
    campaign: Schema.Struct({ id: googleAdsId }),
    campaignCriterion: Schema.Struct({
      type: Schema.Literals(["LOCATION", "LANGUAGE"]),
      negative: Schema.Literal(false),
      bidModifier: Schema.optional(Schema.Literal(1)),
      status: Schema.Literal("ENABLED"),
      location: Schema.optional(
        Schema.Struct({ geoTargetConstant: Schema.String })
      ),
      language: Schema.optional(
        Schema.Struct({ languageConstant: Schema.String })
      ),
    }),
  })
);

export const confirmSearchConfiguration = Effect.fnUntraced(function* (
  credentials: GoogleAdsCredentials,
  plan: SearchPlan,
  receipt?: { campaignId: string; budgetId: string },
  expectedStatus: "PAUSED" | "ENABLED" = "PAUSED"
) {
  const { draft, providerName, loginCustomerId } = plan.preview;
  const route = { customerId: draft.customerId, loginCustomerId };
  const page = yield* searchGoogleAds(
    credentials,
    route,
    googlePage(
      Schema.Struct({
        campaign: Schema.Struct({
          resourceName: Schema.String,
          id: googleAdsId,
          ...noRedirects,
          name: Schema.Literal(providerName),
          status: Schema.Literal(expectedStatus),
          advertisingChannelType: Schema.Literal("SEARCH"),
          campaignBudget: Schema.String,
          startDateTime: Schema.Literal(draft.start + " 00:00:00"),
          endDateTime: Schema.Literal(draft.end + " 23:59:59"),
          biddingStrategyType: Schema.Literal("MANUAL_CPC"),
          containsEuPoliticalAdvertising: Schema.Literal(
            draft.politicalAdvertising
          ),
          networkSettings: Schema.Struct({
            targetGoogleSearch: Schema.Literal(true),
            targetSearchNetwork: Schema.Literal(false),
            targetContentNetwork: Schema.Literal(false),
            targetPartnerSearchNetwork: Schema.Literal(false),
          }),
          geoTargetTypeSetting: Schema.Struct({
            positiveGeoTargetType: Schema.Literal("PRESENCE"),
          }),
        }),
        campaignBudget: Schema.Struct({
          resourceName: Schema.String,
          totalAmountMicros: Schema.Literal(draft.totalBudgetMicros),
          explicitlyShared: Schema.Literal(false),
          period: Schema.Literal("CUSTOM_PERIOD"),
          deliveryMethod: Schema.Literal("STANDARD"),
        }),
      })
    ),
    `SELECT campaign.resource_name, campaign.id, campaign.name, campaign.status, campaign.advertising_channel_type,
 campaign.tracking_url_template, campaign.final_url_suffix, campaign.campaign_budget, campaign.start_date_time, campaign.end_date_time, campaign.bidding_strategy_type,
 campaign.contains_eu_political_advertising, campaign.network_settings.target_google_search,
 campaign.network_settings.target_search_network, campaign.network_settings.target_content_network,
 campaign.network_settings.target_partner_search_network, campaign.geo_target_type_setting.positive_geo_target_type,
 campaign_budget.resource_name, campaign_budget.total_amount_micros, campaign_budget.explicitly_shared,
 campaign_budget.period, campaign_budget.delivery_method FROM campaign WHERE campaign.name LIKE '${plan.prefix}%' LIMIT 2`
  );
  const match = page.results?.[0];
  if (!match || page.results?.length !== 1 || page.nextPageToken) {
    return yield* googleAdsFailure("uncertain");
  }
  const base = "customers/" + draft.customerId;
  const campaignId = match.campaign.id;
  const budgetId = resourceId(
    match.campaignBudget.resourceName,
    base + "/campaignBudgets/"
  );
  if (
    !budgetId ||
    match.campaign.resourceName !== base + "/campaigns/" + campaignId ||
    match.campaign.campaignBudget !== match.campaignBudget.resourceName ||
    (receipt &&
      (receipt.campaignId !== campaignId || receipt.budgetId !== budgetId))
  ) {
    return yield* googleAdsFailure("uncertain");
  }
  const targets = yield* searchGoogleAds(
    credentials,
    route,
    criteria,
    `SELECT campaign.id, campaign_criterion.type, campaign_criterion.negative, campaign_criterion.bid_modifier, campaign_criterion.status,
 campaign_criterion.location.geo_target_constant, campaign_criterion.language.language_constant
 FROM campaign_criterion WHERE campaign.id = ${campaignId} AND campaign_criterion.status != 'REMOVED'`
  );
  const expected = new Set([
    ...draft.locationIds.map((id) => "geoTargetConstants/" + id),
    ...draft.languageIds.map((id) => "languageConstants/" + id),
  ]);
  if (targets.nextPageToken || targets.results?.length !== expected.size) {
    return yield* googleAdsFailure("uncertain");
  }
  for (const { campaign, campaignCriterion: criterion } of targets.results) {
    const location = criterion.type === "LOCATION";
    const resource = location
      ? criterion.location?.geoTargetConstant
      : criterion.language?.languageConstant;
    if (
      campaign.id !== campaignId ||
      !resource ||
      !resource.startsWith(
        location ? "geoTargetConstants/" : "languageConstants/"
      ) ||
      !expected.delete(resource)
    ) {
      return yield* googleAdsFailure("uncertain");
    }
  }
  if (draft.adGroup) {
    yield* confirmAdGroup(credentials, route, campaignId, draft.adGroup);
  }
  return { campaignId, budgetId };
});
