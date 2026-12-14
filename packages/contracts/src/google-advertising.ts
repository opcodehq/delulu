import {
  AdvertisingCount,
  AdvertisingDay,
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

export function googleAdsScopes(measurement = false) {
  const ads = "https://www.googleapis.com/auth/adwords";
  return measurement
    ? [ads, "https://www.googleapis.com/auth/datamanager"]
    : [ads];
}

export const GoogleAdsRoute = Schema.Struct({
  customerId: id,
  loginCustomerId: Schema.NullOr(id),
});
const selection = { customerId: id, grantId: uuid };
export const GoogleConversionKey = Schema.Struct({
  ...selection,
  actionId: id,
  eventId: uuid.check(
    Schema.makeFilter((value) => value === value.toLowerCase())
  ),
});
export const GoogleConversionEvent = Schema.Struct({
  ...GoogleConversionKey.fields,
  occurredAt: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  gclid: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{1,512}$/)),
  currency: Schema.String.check(Schema.isPattern(/^[A-Z]{3}$/)),
  value: Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0)),
  adUserData: Schema.Literal("granted"),
  adPersonalization: Schema.Literals(["granted", "denied"]),
});
export const SubmitGoogleConversion = Schema.Struct({
  ...GoogleConversionEvent.fields,
  action: Schema.Literal("SUBMIT_CONVERSION"),
});
export const GoogleConversionHistory = Schema.Struct({
  ...selection,
  actionId: id,
  cursor: Schema.optional(cursor),
  limit: Schema.optional(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 25 }))
  ),
});
export const GoogleConversionStatus = Schema.Struct({
  attempts: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  ...GoogleConversionKey.fields,
  phase: Schema.Literals([
    "validated",
    "expired",
    "sending",
    "rejected",
    "uncertain",
    "accepted",
    "processing",
    "succeeded",
    "failed",
    "partial",
  ]),
  errors: Schema.Array(
    Schema.Literals([
      "invalid_click",
      "duplicate",
      "consent",
      "too_old",
      "other",
    ])
  ),
  warnings: Schema.Boolean,
  validatedAt: Schema.NonEmptyString,
  submittedAt: Schema.NullOr(Schema.NonEmptyString),
});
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
export const GoogleConversionActions = Schema.Struct({
  ...page,
  conversionActions: Schema.Array(
    Schema.Struct({
      id,
      ownerCustomerId: Schema.NullOr(id),
      name: label,
      type: Schema.NonEmptyString,
      category: Schema.NonEmptyString,
      status: Schema.NonEmptyString,
      primaryForGoal: Schema.NullOr(Schema.Boolean),
      countingType: label,
      attributionModel: label,
      clickThroughLookbackWindowDays: count,
      viewThroughLookbackWindowDays: count,
    })
  ).check(Schema.isMaxLength(10_000)),
});
const deliveryKind = Schema.Literals(["adGroups", "ads"]);
export const GoogleAdsDeliverySettings = Schema.Struct({
  ...page,
  kind: deliveryKind,
  items: Schema.Array(
    Schema.Struct({
      campaignId: id,
      campaignStatus: Schema.NonEmptyString,
      groupId: id,
      groupName: label,
      groupStatus: Schema.NonEmptyString,
      groupType: Schema.NonEmptyString,
      cpcBidMicros: count,
      ad: Schema.NullOr(
        Schema.Struct({
          id,
          name: label,
          type: Schema.NonEmptyString,
          status: Schema.NonEmptyString,
          approvalStatus: label,
          reviewStatus: label,
        })
      ),
    })
  ).check(Schema.isMaxLength(10_000)),
}).check(
  Schema.makeFilter((value) =>
    value.items.every((item) => (item.ad !== null) === (value.kind === "ads"))
  )
);
export const GoogleAdsCampaigns = Schema.Struct({
  ...page,
  campaigns: Schema.Array(
    Schema.Struct({
      id,
      name: label,
      status: Schema.NonEmptyString,
      channel: Schema.NonEmptyString,
      biddingStrategy: label,
      budget: Schema.NullOr(
        Schema.Struct({
          id,
          period: label,
          amountMicros: count,
          totalAmountMicros: count,
          shared: Schema.NullOr(Schema.Boolean),
        })
      ),
    })
  ).check(Schema.isMaxLength(10_000)),
});
export const GoogleAdsReport = Schema.Struct({
  ...page,
  ...googleReportRange,
  rows: Schema.Array(
    Schema.Struct({
      date: Schema.optional(AdvertisingDay),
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
      conversions: Schema.NullOr(Schema.Finite),
      conversionsValue: Schema.NullOr(Schema.Finite),
    })
  ).check(Schema.isMaxLength(10_000)),
});
const request = { ...selection, cursor: Schema.optional(cursor) };
const report = Schema.Struct({ ...request, ...googleReportRange }).check(
  Schema.makeFilter((q) => q.since <= q.until)
);
const root = { ...proof.fields, rootId: id };
const positiveInt64 = Schema.String.check(
  Schema.isPattern(/^[1-9][0-9]{0,18}$/),
  Schema.makeFilter(
    (value) => value.length < 19 || value <= "9223372036854775807"
  )
);
const targets = Schema.Array(positiveInt64).check(
  Schema.isMinLength(1),
  Schema.isMaxLength(100),
  Schema.makeFilter((ids) => new Set(ids).size === ids.length)
);
const currencyCode = Schema.String.check(Schema.isPattern(/^[A-Z]{3}$/));
const control = /[\p{Cc}\p{Cf}]/u;
const whitespace = /\s+/u;
const unsafeUrl = /[\s\\]/u;
const copy = (limit: number) =>
  Schema.NonEmptyString.check(
    Schema.isMaxLength(limit),
    Schema.makeFilter((value) => value.trim() === value && !control.test(value))
  );
const assets = (min: number, max: number, length: number) =>
  Schema.Array(copy(length)).check(
    Schema.isMinLength(min),
    Schema.isMaxLength(max),
    Schema.makeFilter(
      (values) =>
        new Set(values.map((value) => value.toLowerCase())).size ===
        values.length
    )
  );
const keyword = Schema.Struct({
  text: copy(80).check(
    Schema.makeFilter((value) => value.split(whitespace).length <= 10)
  ),
  matchType: Schema.Literals(["EXACT", "PHRASE", "BROAD"]),
});
export const GoogleSearchAdGroup = Schema.Struct({
  name: copy(255),
  cpcBidMicros: positiveInt64,
  keywords: Schema.Array(keyword).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(100),
    Schema.makeFilter(
      (values) =>
        new Set(
          values.map((item) => item.matchType + ":" + item.text.toLowerCase())
        ).size === values.length
    )
  ),
  finalUrl: copy(2048).check(
    Schema.makeFilter((value) => {
      if (
        unsafeUrl.test(value) ||
        !value.startsWith("https://") ||
        !URL.canParse(value)
      ) {
        return false;
      }
      const url = new URL(value);
      return !(url.username || url.password) && url.hostname.includes(".");
    })
  ),
  headlines: assets(3, 15, 30),
  descriptions: assets(2, 4, 90),
});
export function normalizeGoogleAdGroup(group: typeof GoogleSearchAdGroup.Type) {
  const keywords = group.keywords
    .map(({ text, matchType }) => ({ text, matchType }))
    .sort((a, b) => {
      const left = a.matchType + ":" + a.text;
      const right = b.matchType + ":" + b.text;
      return left < right ? -1 : left > right ? 1 : 0;
    });
  return {
    name: group.name,
    cpcBidMicros: group.cpcBidMicros,
    keywords,
    finalUrl: group.finalUrl,
    headlines: group.headlines,
    descriptions: group.descriptions,
  };
}
export const GoogleSearchDraft = Schema.Struct({
  ...selection,
  adGroup: Schema.optional(GoogleSearchAdGroup),
  name: Schema.NonEmptyString.check(
    Schema.isMaxLength(128),
    Schema.makeFilter((value) => value.trim() === value)
  ),
  currency: currencyCode,
  totalBudgetMicros: positiveInt64,
  start: AdvertisingDay,
  end: AdvertisingDay,
  locationIds: targets,
  languageIds: targets,
  politicalAdvertising: Schema.Literals([
    "CONTAINS_EU_POLITICAL_ADVERTISING",
    "DOES_NOT_CONTAIN_EU_POLITICAL_ADVERTISING",
  ]),
}).check(
  Schema.makeFilter((draft) => {
    const days =
      (Date.parse(draft.end) - Date.parse(draft.start)) / 86_400_000 + 1;
    return (
      days >= 3 &&
      days <= 90 &&
      (!draft.adGroup ||
        BigInt(draft.adGroup.cpcBidMicros) <= BigInt(draft.totalBudgetMicros))
    );
  })
);
const revision = Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/));
export const GoogleCampaignKey = Schema.Struct({ ...selection, revision });
export const GoogleCampaignState = Schema.Union([
  Schema.Struct({
    ...GoogleCampaignKey.fields,
    phase: Schema.Literals(["previewed", "creating", "uncertain"]),
  }),
  Schema.Struct({
    ...GoogleCampaignKey.fields,
    phase: Schema.Literals([
      "activating",
      "pausing",
      "activation_uncertain",
      "pause_uncertain",
    ]),
    changeId: uuid,
    campaignId: id,
    budgetId: id,
  }),
  Schema.Struct({
    ...GoogleCampaignKey.fields,
    phase: Schema.Literals(["paused", "enabled"]),
    campaignId: id,
    budgetId: id,
    confirmedAt: Schema.NonEmptyString,
  }),
]);
export const GoogleSearchHistory = Schema.Struct({
  entries: Schema.Array(
    Schema.Struct({
      state: GoogleCampaignState,
      name: Schema.NonEmptyString,
      requestedAt: Schema.NonEmptyString,
    })
  ).check(Schema.isMaxLength(25)),
  nextCursor: Schema.NullOr(revision),
});
export const GoogleSearchPreview = Schema.Struct({
  draft: GoogleSearchDraft,
  loginCustomerId: Schema.NullOr(id),
  timeZone: Schema.NonEmptyString,
  testAccount: Schema.Boolean,
  revision,
  providerName: Schema.NonEmptyString,
  channel: Schema.Literal("SEARCH"),
  status: Schema.Literal("PAUSED"),
  bidding: Schema.Literal("MANUAL_CPC"),
  geoTargeting: Schema.Literal("PRESENCE"),
  network: Schema.Literal("GOOGLE_SEARCH"),
  validationOnly: Schema.Literal(true),
});
const approvalKey = { ...GoogleCampaignKey.fields, approvalId: uuid };
const spendTerms = {
  ...approvalKey,
  campaignId: id,
  budgetId: id,
  currency: currencyCode,
  totalBudgetMicros: positiveInt64,
};
export const ApproveGoogleSpend = Schema.Struct({
  ...spendTerms,
  action: Schema.Literal("APPROVE_SPEND"),
});
export const RevokeGoogleSpend = Schema.Struct({
  ...approvalKey,
  action: Schema.Literal("REVOKE_SPEND"),
});
export const GoogleSpendApproval = Schema.Struct({
  ...spendTerms,
  status: Schema.Literals(["approved", "expired", "revoked", "used"]),
  usedAt: Schema.NullOr(Schema.NonEmptyString),
  approvedAt: Schema.NonEmptyString,
  approvedBy: Schema.NonEmptyString,
  expiresAt: Schema.NonEmptyString,
  revokedAt: Schema.NullOr(Schema.NonEmptyString),
  revokedBy: Schema.NullOr(Schema.NonEmptyString),
});
export const GoogleAuditRequest = Schema.Struct({
  ...GoogleCampaignKey.fields,
  kind: Schema.Literals(["approvals", "changes"]),
  after: Schema.optional(uuid),
  limit: Schema.optional(
    Schema.Int.check(
      Schema.isGreaterThanOrEqualTo(1),
      Schema.isLessThanOrEqualTo(25)
    )
  ),
});
const auditedCampaign = {
  ...GoogleCampaignKey.fields,
  campaignId: id,
  budgetId: id,
};
export const GoogleAuditPage = Schema.Union([
  Schema.Struct({
    ...auditedCampaign,
    kind: Schema.Literal("approvals"),
    entries: Schema.Array(GoogleSpendApproval).check(Schema.isMaxLength(25)),
    nextCursor: Schema.NullOr(uuid),
  }),
  Schema.Struct({
    ...auditedCampaign,
    kind: Schema.Literal("changes"),
    entries: Schema.Array(
      Schema.Struct({
        changeId: uuid,
        approvalId: Schema.NullOr(uuid),
        desiredStatus: Schema.Literals(["PAUSED", "ENABLED"]),
        requestedBy: Schema.NonEmptyString,
        requestedAt: Schema.NonEmptyString,
        confirmedBy: Schema.NullOr(Schema.NonEmptyString),
        confirmedAt: Schema.NullOr(Schema.NonEmptyString),
      })
    ).check(Schema.isMaxLength(25)),
    nextCursor: Schema.NullOr(uuid),
  }),
]);
export const GoogleSpendReview = Schema.Struct({
  ...GoogleCampaignKey.fields,
  campaignId: id,
  budgetId: id,
  draft: GoogleSearchDraft,
  providerName: Schema.NonEmptyString,
  loginCustomerId: Schema.NullOr(id),
  testAccount: Schema.Boolean,
  timeZone: Schema.NonEmptyString,
  latest: Schema.NullOr(GoogleSpendApproval),
});
export const ActivateGoogleSearch = Schema.Struct({
  ...spendTerms,
  action: Schema.Literal("ACTIVATE"),
});
export const GoogleSearchChange = Schema.Struct({
  ...GoogleCampaignKey.fields,
  campaignId: id,
  changeId: uuid,
});
export const PauseGoogleSearch = Schema.Struct({
  ...GoogleSearchChange.fields,
  action: Schema.Literal("PAUSE"),
});
const group = HttpApiGroup.make("googleAds")
  .add(
    HttpApiEndpoint.post("activateGoogleSearch", "/campaigns/search/activate", {
      ...common,
      payload: ActivateGoogleSearch,
      success: GoogleCampaignState,
    }),
    HttpApiEndpoint.post("pauseGoogleSearch", "/campaigns/search/pause", {
      ...common,
      payload: PauseGoogleSearch,
      success: GoogleCampaignState,
    }),
    HttpApiEndpoint.post(
      "reconcileGoogleChange",
      "/campaigns/search/change/reconcile",
      { ...common, payload: GoogleSearchChange, success: GoogleCampaignState }
    ),
    HttpApiEndpoint.post("auditGoogleSpend", "/campaigns/search/spend/audit", {
      ...common,
      payload: GoogleAuditRequest,
      success: GoogleAuditPage,
    }),
    HttpApiEndpoint.post(
      "reviewGoogleSpend",
      "/campaigns/search/spend/review",
      { ...common, payload: GoogleCampaignKey, success: GoogleSpendReview }
    ),
    HttpApiEndpoint.post(
      "approveGoogleSpend",
      "/campaigns/search/spend/approve",
      { ...common, payload: ApproveGoogleSpend, success: GoogleSpendApproval }
    ),
    HttpApiEndpoint.post(
      "revokeGoogleSpend",
      "/campaigns/search/spend/revoke",
      { ...common, payload: RevokeGoogleSpend, success: GoogleSpendApproval }
    ),
    HttpApiEndpoint.post(
      "createPausedSearch",
      "/campaigns/search/create-paused",
      {
        ...common,
        payload: Schema.Struct({
          ...GoogleCampaignKey.fields,
          action: Schema.Literal("CREATE_PAUSED"),
        }),
        success: GoogleCampaignState,
      }
    ),
    HttpApiEndpoint.post("searchHistory", "/campaigns/search/history", {
      ...common,
      payload: Schema.Struct({
        ...selection,
        after: Schema.optional(revision),
      }),
      success: GoogleSearchHistory,
    }),
    HttpApiEndpoint.post("searchStatus", "/campaigns/search/status", {
      ...common,
      payload: GoogleCampaignKey,
      success: GoogleCampaignState,
    }),
    HttpApiEndpoint.post("reconcileSearch", "/campaigns/search/reconcile", {
      ...common,
      payload: GoogleCampaignKey,
      success: GoogleCampaignState,
    }),
    HttpApiEndpoint.post("previewSearch", "/campaigns/search/preview", {
      ...common,
      payload: GoogleSearchDraft,
      success: GoogleSearchPreview,
    }),
    HttpApiEndpoint.post("start", "/start", {
      ...common,
      payload: Schema.Struct({
        measurement: Schema.optional(Schema.Literal(true)),
      }),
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
    HttpApiEndpoint.post("deliverySettings", "/delivery-settings", {
      ...common,
      payload: Schema.Struct({ ...request, kind: deliveryKind }),
      success: GoogleAdsDeliverySettings,
    }),
    HttpApiEndpoint.post("campaigns", "/campaigns", {
      ...common,
      payload: Schema.Struct(request),
      success: GoogleAdsCampaigns,
    }),
    HttpApiEndpoint.post("validateGoogleConversion", "/conversions/validate", {
      ...common,
      payload: GoogleConversionEvent,
      success: GoogleConversionStatus,
    }),
    HttpApiEndpoint.post("submitGoogleConversion", "/conversions/submit", {
      ...common,
      payload: SubmitGoogleConversion,
      success: GoogleConversionStatus,
    }),
    HttpApiEndpoint.post("googleConversionHistory", "/conversions/history", {
      ...common,
      payload: GoogleConversionHistory,
      success: Schema.Struct({
        events: Schema.Array(GoogleConversionStatus).check(
          Schema.isMaxLength(25)
        ),
        nextCursor: Schema.NullOr(cursor),
      }),
    }),
    HttpApiEndpoint.post("googleConversionStatus", "/conversions/status", {
      ...common,
      payload: GoogleConversionKey,
      success: GoogleConversionStatus,
    }),
    HttpApiEndpoint.post("conversionActions", "/conversion-actions", {
      ...common,
      payload: Schema.Struct(request),
      success: GoogleConversionActions,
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
