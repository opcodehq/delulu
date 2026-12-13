import {
  GoogleSearchDraft,
  normalizeGoogleAdGroup,
} from "@delulu/contracts/google-advertising";
import { Clock, Effect, Schema } from "effect";
import { digest } from "./advertising-session";
import { googleAdsFailure } from "./google-ads";

const emptyOrControl = /[\p{Cc}\p{Cf}]/u;
export const parseSearchDraft = Effect.fnUntraced(function* (input: unknown) {
  const draft = yield* Schema.decodeUnknownEffect(GoogleSearchDraft)(input, {
    onExcessProperty: "error",
  }).pipe(Effect.mapError(() => googleAdsFailure("invalid")));
  if (emptyOrControl.test(draft.name)) {
    return yield* googleAdsFailure("invalid");
  }
  const group = draft.adGroup;
  return {
    ...draft,
    ...(group ? { adGroup: normalizeGoogleAdGroup(group) } : {}),
    locationIds: [...draft.locationIds].sort(),
    languageIds: [...draft.languageIds].sort(),
  };
});

interface Account {
  readonly currency: string;
  readonly timeZone: string;
  readonly loginCustomerId: string | null;
  readonly testAccount: boolean;
}

// Temporary resource names let Google validate the budget, campaign and all
// criteria, keywords and responsive ad as one transaction.
export const searchCampaignPlan = Effect.fnUntraced(function* (
  draft: typeof GoogleSearchDraft.Type,
  account: Account,
  binding: string
) {
  yield* checkStart(draft, account);
  return yield* buildSearchPlan(draft, account, binding);
});

export const checkStart = Effect.fnUntraced(function* (
  draft: typeof GoogleSearchDraft.Type,
  account: Account
) {
  const now = yield* Clock.currentTimeMillis;
  const today = yield* Effect.try({
    try: () =>
      new Intl.DateTimeFormat("sv-SE", { timeZone: account.timeZone }).format(
        now
      ),
    catch: () => googleAdsFailure("invalid"),
  });
  if (account.currency !== draft.currency || draft.start <= today) {
    return yield* googleAdsFailure("invalid");
  }
});
export const buildSearchPlan = Effect.fnUntraced(function* (
  draft: typeof GoogleSearchDraft.Type,
  account: Account,
  binding: string
) {
  // A deterministic prefix supports a read-only lookup after a lost reply.
  // Use ordered primitives so jsonb key ordering cannot change the identity.
  const group = draft.adGroup;
  const marker = yield* digest(
    JSON.stringify([
      binding,
      draft.name,
      draft.currency,
      draft.totalBudgetMicros,
      draft.start,
      draft.end,
      draft.locationIds,
      draft.languageIds,
      draft.politicalAdvertising,
      ...(group
        ? [
            group.name,
            group.cpcBidMicros,
            group.keywords.map((item) => [item.text, item.matchType]),
            group.finalUrl,
            group.headlines,
            group.descriptions,
          ]
        : []),
    ])
  );
  const prefix = "DL-" + marker.slice(0, 32) + "-";
  const providerName = prefix + draft.name;
  const base = "customers/" + draft.customerId;
  const campaign = base + "/campaigns/-2";
  const budget = base + "/campaignBudgets/-1";
  const adGroup = base + "/adGroups/-3";
  const operations = [
    {
      campaignBudgetOperation: {
        create: {
          resourceName: budget,
          period: "CUSTOM_PERIOD",
          totalAmountMicros: draft.totalBudgetMicros,
          explicitlyShared: false,
          deliveryMethod: "STANDARD",
        },
      },
    },
    {
      campaignOperation: {
        create: {
          resourceName: campaign,
          name: providerName,
          status: "PAUSED",
          advertisingChannelType: "SEARCH",
          campaignBudget: budget,
          manualCpc: {},
          startDateTime: draft.start + " 00:00:00",
          endDateTime: draft.end + " 23:59:59",
          containsEuPoliticalAdvertising: draft.politicalAdvertising,
          networkSettings: {
            targetGoogleSearch: true,
            targetSearchNetwork: false,
            targetContentNetwork: false,
            targetPartnerSearchNetwork: false,
          },
          geoTargetTypeSetting: { positiveGeoTargetType: "PRESENCE" },
        },
      },
    },
    ...draft.locationIds.map((id) => ({
      campaignCriterionOperation: {
        create: {
          campaign,
          location: { geoTargetConstant: "geoTargetConstants/" + id },
        },
      },
    })),
    ...draft.languageIds.map((id) => ({
      campaignCriterionOperation: {
        create: {
          campaign,
          language: { languageConstant: "languageConstants/" + id },
        },
      },
    })),
    ...(group
      ? [
          {
            adGroupOperation: {
              create: {
                resourceName: adGroup,
                campaign,
                name: group.name,
                type: "SEARCH_STANDARD",
                status: "ENABLED",
                cpcBidMicros: group.cpcBidMicros,
              },
            },
          },
          ...group.keywords.map(({ text, matchType }) => ({
            adGroupCriterionOperation: {
              create: {
                adGroup,
                status: "ENABLED",
                keyword: { text, matchType },
              },
            },
          })),
          {
            adGroupAdOperation: {
              create: {
                adGroup,
                status: "ENABLED",
                ad: {
                  finalUrls: [group.finalUrl],
                  responsiveSearchAd: {
                    headlines: group.headlines.map((text) => ({ text })),
                    descriptions: group.descriptions.map((text) => ({ text })),
                  },
                },
              },
            },
          },
        ]
      : []),
  ];
  const revision = yield* digest(
    JSON.stringify([
      "google-search",
      1,
      binding,
      account.currency,
      account.timeZone,
      account.testAccount,
      operations,
    ])
  );
  return {
    operations,
    prefix,
    preview: {
      providerName,
      draft,
      revision,
      timeZone: account.timeZone,
      loginCustomerId: account.loginCustomerId,
      testAccount: account.testAccount,
      channel: "SEARCH",
      status: "PAUSED",
      bidding: "MANUAL_CPC",
      geoTargeting: "PRESENCE",
      network: "GOOGLE_SEARCH",
      validationOnly: true,
    } as const,
  };
});
export type SearchPlan = Effect.Success<ReturnType<typeof buildSearchPlan>>;
