import { GoogleSearchDraft } from "@delulu/contracts/google-advertising";
import { Clock, Effect, Schema } from "effect";
import { digest } from "./advertising-session";
import { googleAdsFailure } from "./google-ads";

const emptyOrControl = /[\p{Cc}\p{Cf}]/u;
export const parseSearchDraft = Effect.fnUntraced(function* (
  input: typeof GoogleSearchDraft.Type
) {
  const draft = yield* Schema.decodeUnknownEffect(GoogleSearchDraft)(input, {
    onExcessProperty: "error",
  }).pipe(Effect.mapError(() => googleAdsFailure("invalid")));
  if (emptyOrControl.test(draft.name)) {
    return yield* googleAdsFailure("invalid");
  }
  return {
    ...draft,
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
// criteria as one transaction. No ads or ad groups are included in this draft.
export const searchCampaignPlan = Effect.fnUntraced(function* (
  draft: typeof GoogleSearchDraft.Type,
  account: Account,
  binding: string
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
  const base = "customers/" + draft.customerId;
  const campaign = base + "/campaigns/-2";
  const budget = base + "/campaignBudgets/-1";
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
          name: draft.name,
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
    preview: {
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
