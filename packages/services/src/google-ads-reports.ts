import {
  AdvertisingCount,
  AdvertisingDay,
  googleReportRange,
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
  resourceId,
} from "./google-ads";

export const reportQuery = Schema.Struct({
  ...googleReportRange,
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
    segments: Schema.optional(Schema.Struct({ date: AdvertisingDay })),
    metrics: Schema.optional(
      Schema.Struct({
        costMicros: Schema.optional(AdvertisingCount),
        clicks: Schema.optional(AdvertisingCount),
        impressions: Schema.optional(AdvertisingCount),
        conversions: Schema.optional(Schema.Finite),
        conversionsValue: Schema.optional(Schema.Finite),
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

// Bind a continuation to the exact projection as well as its reporting dates.
export function googleReportStatement(input: typeof reportQuery.Type) {
  const { level, since, until } = input;
  const { table, fields } = dimensions[level];
  const select = [
    "customer.id",
    "customer.currency_code",
    ...fields,
    ...(input.breakdown === "day" ? ["segments.date"] : []),
    "metrics.cost_micros",
    "metrics.clicks",
    "metrics.impressions",
    "metrics.conversions",
    "metrics.conversions_value",
  ];
  return (
    "SELECT " +
    select.join(", ") +
    " FROM " +
    table +
    " WHERE segments.date BETWEEN '" +
    since +
    "' AND '" +
    until +
    "'"
  );
}

export const googleAdsReport = Effect.fn("GoogleAds.report")(function* (
  credentials: GoogleAdsCredentials,
  route: GoogleAdsRoute,
  input: typeof reportQuery.Type
) {
  if (!Schema.is(reportQuery)(input)) {
    return yield* googleAdsFailure("invalid");
  }
  const { level, since, until, pageToken, breakdown } = input;
  const query = googleReportStatement(input);
  const { account, page } = yield* readGoogleAdsPage(
    credentials,
    route,
    reportPage,
    query,
    pageToken
  );
  if (page.nextPageToken && level === "account" && !breakdown) {
    return yield* googleAdsFailure("invalid");
  }
  const seen = new Set<string>();
  const rows = [];
  for (const {
    customer,
    campaign,
    adGroup,
    adGroupAd,
    segments,
    metrics,
  } of page.results ?? []) {
    const item = adGroupAd?.ad;
    if (
      Boolean(segments) !== (breakdown === "day") ||
      (segments && (segments.date < since || segments.date > until)) ||
      customer.id !== account.customerId ||
      customer.currencyCode !== account.currency ||
      Boolean(campaign) !== (level !== "account") ||
      Boolean(adGroup) !== (level === "adGroup" || level === "ad") ||
      Boolean(item) !== (level === "ad")
    ) {
      return yield* googleAdsFailure("invalid");
    }
    const identity = item
      ? adGroup?.id + "/" + item.id
      : (adGroup?.id ?? campaign?.id ?? customer.id);
    const key = segments ? segments.date + "/" + identity : identity;
    if (seen.has(key)) {
      return yield* googleAdsFailure("invalid");
    }
    seen.add(key);
    const costMicros = metrics?.costMicros ?? null;
    rows.push({
      ...segments,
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
      conversions: metrics?.conversions ?? null,
      conversionsValue: metrics?.conversionsValue ?? null,
    });
  }
  return {
    account,
    ...(breakdown ? { breakdown } : {}),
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
  const query =
    "SELECT asset.resource_name, asset.id, asset.name, asset.type FROM asset ORDER BY asset.id";
  const { account, page } = yield* readGoogleAdsPage(
    credentials,
    route,
    assetPage,
    query,
    after
  );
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

const conversionPage = googlePage(
  Schema.Struct({
    conversionAction: Schema.Struct({
      ...entity.fields,
      resourceName: Schema.NonEmptyString,
      ownerCustomer: Schema.optional(Schema.NullOr(Schema.NonEmptyString)),
      type: Schema.NonEmptyString,
      category: Schema.NonEmptyString,
      status: Schema.NonEmptyString,
      primaryForGoal: Schema.optional(Schema.Boolean),
      countingType: Schema.optional(Schema.NonEmptyString),
      attributionModelSettings: Schema.optional(
        Schema.Struct({
          attributionModel: Schema.optional(Schema.NonEmptyString),
        })
      ),
      clickThroughLookbackWindowDays: Schema.optional(AdvertisingCount),
      viewThroughLookbackWindowDays: Schema.optional(AdvertisingCount),
    }),
  })
);

export const googleConversionActions = Effect.fn("GoogleAds.conversionActions")(
  function* (
    credentials: GoogleAdsCredentials,
    route: GoogleAdsRoute,
    after?: string,
    actionId?: string
  ) {
    if (actionId !== undefined && !Schema.is(googleAdsId)(actionId)) {
      return yield* googleAdsFailure("invalid");
    }
    const filter = actionId ? " WHERE conversion_action.id = " + actionId : "";
    const query = `SELECT conversion_action.resource_name, conversion_action.id,
 conversion_action.owner_customer, conversion_action.name, conversion_action.type,
 conversion_action.category, conversion_action.status, conversion_action.primary_for_goal,
 conversion_action.counting_type, conversion_action.attribution_model_settings.attribution_model,
 conversion_action.click_through_lookback_window_days, conversion_action.view_through_lookback_window_days
 FROM conversion_action${filter} ORDER BY conversion_action.id`;
    const { account, page } = yield* readGoogleAdsPage(
      credentials,
      route,
      conversionPage,
      query,
      after
    );
    const seen = new Set<string>();
    const conversionActions = [];
    for (const { conversionAction: action } of page.results ?? []) {
      // Ownership is metadata. Never use it to change the authorized customer route.
      const ownerCustomerId = resourceId(
        action.ownerCustomer ?? undefined,
        "customers/"
      );
      if (
        seen.has(action.id) ||
        (action.ownerCustomer && !ownerCustomerId) ||
        action.resourceName !==
          "customers/" + account.customerId + "/conversionActions/" + action.id
      ) {
        return yield* googleAdsFailure("invalid");
      }
      seen.add(action.id);
      conversionActions.push({
        id: action.id,
        ownerCustomerId: ownerCustomerId ?? null,
        name: action.name ?? null,
        type: action.type,
        category: action.category,
        status: action.status,
        primaryForGoal: action.primaryForGoal ?? null,
        countingType: action.countingType ?? null,
        attributionModel:
          action.attributionModelSettings?.attributionModel ?? null,
        clickThroughLookbackWindowDays:
          action.clickThroughLookbackWindowDays ?? null,
        viewThroughLookbackWindowDays:
          action.viewThroughLookbackWindowDays ?? null,
      });
    }
    return {
      account,
      conversionActions,
      nextPageToken: page.nextPageToken ?? null,
      fetchedAt: Date.now(),
    };
  }
);

const campaignSettingsPage = googlePage(
  Schema.Struct({
    campaign: Schema.Struct({
      ...entity.fields,
      resourceName: Schema.NonEmptyString,
      status: Schema.NonEmptyString,
      advertisingChannelType: Schema.NonEmptyString,
      biddingStrategyType: Schema.optional(Schema.NonEmptyString),
      campaignBudget: Schema.optional(Schema.NonEmptyString),
    }),
    campaignBudget: Schema.optional(
      Schema.Struct({
        resourceName: Schema.NonEmptyString,
        period: Schema.optional(Schema.NonEmptyString),
        amountMicros: Schema.optional(AdvertisingCount),
        totalAmountMicros: Schema.optional(AdvertisingCount),
        explicitlyShared: Schema.optional(Schema.Boolean),
      })
    ),
  })
);

export const googleAdsCampaigns = Effect.fn("GoogleAds.campaigns")(function* (
  credentials: GoogleAdsCredentials,
  route: GoogleAdsRoute,
  after?: string
) {
  const { account, page } = yield* readGoogleAdsPage(
    credentials,
    route,
    campaignSettingsPage,
    `SELECT campaign.resource_name, campaign.id, campaign.name, campaign.status,
 campaign.advertising_channel_type, campaign.bidding_strategy_type, campaign.campaign_budget,
 campaign_budget.resource_name, campaign_budget.period, campaign_budget.amount_micros,
 campaign_budget.total_amount_micros, campaign_budget.explicitly_shared
 FROM campaign ORDER BY campaign.id`,
    after
  );
  const base = "customers/" + account.customerId;
  const seen = new Set<string>();
  const campaigns = [];
  for (const { campaign, campaignBudget } of page.results ?? []) {
    if (
      seen.has(campaign.id) ||
      campaign.resourceName !== base + "/campaigns/" + campaign.id ||
      campaign.campaignBudget !== campaignBudget?.resourceName
    ) {
      return yield* googleAdsFailure("invalid");
    }
    seen.add(campaign.id);
    let budget = null;
    if (campaignBudget) {
      const id = resourceId(
        campaignBudget.resourceName,
        base + "/campaignBudgets/"
      );
      if (!id) {
        return yield* googleAdsFailure("invalid");
      }
      budget = {
        id,
        period: campaignBudget.period ?? null,
        amountMicros: campaignBudget.amountMicros ?? null,
        totalAmountMicros: campaignBudget.totalAmountMicros ?? null,
        shared: campaignBudget.explicitlyShared ?? null,
      };
    }
    campaigns.push({
      id: campaign.id,
      name: campaign.name ?? null,
      status: campaign.status,
      channel: campaign.advertisingChannelType,
      biddingStrategy: campaign.biddingStrategyType ?? null,
      budget,
    });
  }
  return {
    account,
    campaigns,
    nextPageToken: page.nextPageToken ?? null,
    fetchedAt: Date.now(),
  };
});

const resource = {
  id: googleAdsId,
  resourceName: Schema.NonEmptyString,
  status: Schema.NonEmptyString,
};
const deliveryPage = googlePage(
  Schema.Struct({
    campaign: Schema.Struct(resource),
    adGroup: Schema.Struct({
      ...resource,
      campaign: Schema.NonEmptyString,
      name: Schema.optional(Schema.String),
      type: Schema.NonEmptyString,
      cpcBidMicros: Schema.optional(AdvertisingCount),
    }),
    adGroupAd: Schema.optional(
      Schema.Struct({
        resourceName: Schema.NonEmptyString,
        adGroup: Schema.NonEmptyString,
        status: Schema.NonEmptyString,
        ad,
        policySummary: Schema.optional(
          Schema.Struct({
            approvalStatus: Schema.optional(Schema.NonEmptyString),
            reviewStatus: Schema.optional(Schema.NonEmptyString),
          })
        ),
      })
    ),
  })
);
const groupFields = `campaign.resource_name, campaign.id, campaign.status,
 ad_group.resource_name, ad_group.campaign, ad_group.id, ad_group.name,
 ad_group.type, ad_group.status, ad_group.cpc_bid_micros`;
const deliveryQueries = {
  adGroups: `SELECT ${groupFields} FROM ad_group ORDER BY ad_group.id`,
  ads: `SELECT ${groupFields}, ad_group_ad.resource_name, ad_group_ad.ad_group,
 ad_group_ad.status, ad_group_ad.ad.id, ad_group_ad.ad.name, ad_group_ad.ad.type,
 ad_group_ad.policy_summary.approval_status, ad_group_ad.policy_summary.review_status
 FROM ad_group_ad ORDER BY ad_group.id, ad_group_ad.ad.id`,
};

export const googleAdsDeliverySettings = Effect.fn(
  "GoogleAds.deliverySettings"
)(function* (
  credentials: GoogleAdsCredentials,
  route: GoogleAdsRoute,
  kind: keyof typeof deliveryQueries,
  after?: string
) {
  const { account, page } = yield* readGoogleAdsPage(
    credentials,
    route,
    deliveryPage,
    deliveryQueries[kind],
    after
  );
  const base = "customers/" + account.customerId;
  const groups = new Map<string, string>();
  const seen = new Set<string>();
  const items = [];
  for (const { campaign, adGroup, adGroupAd } of page.results ?? []) {
    const key = adGroupAd?.resourceName ?? adGroup.resourceName;
    if (
      seen.has(key) ||
      campaign.resourceName !== base + "/campaigns/" + campaign.id ||
      adGroup.resourceName !== base + "/adGroups/" + adGroup.id ||
      adGroup.campaign !== campaign.resourceName ||
      (groups.has(adGroup.id) && groups.get(adGroup.id) !== campaign.id) ||
      Boolean(adGroupAd) !== (kind === "ads") ||
      (adGroupAd &&
        (adGroupAd.adGroup !== adGroup.resourceName ||
          key !== base + "/adGroupAds/" + adGroup.id + "~" + adGroupAd.ad.id))
    ) {
      return yield* googleAdsFailure("invalid");
    }
    seen.add(key);
    groups.set(adGroup.id, campaign.id);
    items.push({
      campaignId: campaign.id,
      campaignStatus: campaign.status,
      groupId: adGroup.id,
      groupName: adGroup.name ?? null,
      groupStatus: adGroup.status,
      groupType: adGroup.type,
      cpcBidMicros: adGroup.cpcBidMicros ?? null,
      ad: adGroupAd
        ? {
            id: adGroupAd.ad.id,
            name: adGroupAd.ad.name ?? null,
            type: adGroupAd.ad.type,
            status: adGroupAd.status,
            approvalStatus: adGroupAd.policySummary?.approvalStatus ?? null,
            reviewStatus: adGroupAd.policySummary?.reviewStatus ?? null,
          }
        : null,
    });
  }
  return {
    account,
    kind,
    items,
    nextPageToken: page.nextPageToken ?? null,
    fetchedAt: Date.now(),
  };
});
