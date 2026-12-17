import {
  AdvertisingCount,
  AdvertisingDay,
  advertisingPeriod,
} from "@delulu/core/domain/advertising";
import { Schema } from "effect";
import { HttpApi, HttpApiEndpoint, HttpApiGroup } from "effect/http-api";
import {
  AdvertisingAttemptId,
  AdvertisingCallback,
  AdvertisingProof,
  AdvertisingStart,
  ConversionEventId,
  common,
  conversionFields,
  cursor,
} from "./advertising";
import { Authentication } from "./middleware";

export const MetaAccessMode = Schema.Literals(["report", "manage"]);
export type MetaMode = typeof MetaAccessMode.Type;
export const metaAdsScope = (mode: MetaMode) =>
  mode === "manage" ? "ads_read,ads_management" : "ads_read";
export const MetaAccountId = Schema.String.check(
  Schema.isPattern(/^act_[1-9][0-9]{0,24}$/)
);
export const MetaAttemptId = AdvertisingAttemptId;
export const MetaReceipt = Schema.Struct({
  completionId: MetaAttemptId,
  accountIds: Schema.Array(MetaAccountId).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(25)
  ),
});

export const MetaStart = AdvertisingStart;
export const MetaProof = AdvertisingProof;
export const MetaCallback = AdvertisingCallback;
const attempt = MetaProof.fields;
export const MetaStatus = Schema.Union([
  Schema.Struct({
    management: Schema.optional(Schema.Literal(true)),
    phase: Schema.Literals([
      "pending",
      "issuing",
      "received",
      "selecting",
      "cancelled",
      "expired",
      "uncertain",
    ]),
  }),
  Schema.Struct({ phase: Schema.Literal("completed"), receipt: MetaReceipt }),
]);
export const MetaPageRequest = Schema.Struct({
  ...attempt,
  cursor: Schema.optional(cursor),
});
const MetaAccount = Schema.Struct({
  id: MetaAccountId,
  name: Schema.NonEmptyString,
  status: Schema.Int,
  currency: Schema.NonEmptyString,
  timeZone: Schema.NonEmptyString,
});
export const MetaDisconnect = Schema.Struct({
  accountId: MetaAccountId,
  grantId: MetaAttemptId,
});
const unsafeName = /[\p{Cc}\p{Cf}]/u;
export const MetaCampaignDraft = Schema.Struct({
  ...MetaDisconnect.fields,
  name: Schema.NonEmptyString.check(
    Schema.isMaxLength(128),
    Schema.makeFilter(
      (value) => value.trim() === value && !unsafeName.test(value)
    )
  ),
  currency: Schema.String.check(Schema.isPattern(/^[A-Z]{3}$/)),
  lifetimeBudgetMinor: Schema.String.check(
    Schema.isPattern(/^[1-9][0-9]{0,18}$/),
    Schema.makeFilter(
      (value) => value.length < 19 || value <= "9223372036854775807"
    )
  ),
  objective: Schema.Literals([
    "OUTCOME_TRAFFIC",
    "OUTCOME_AWARENESS",
    "OUTCOME_ENGAGEMENT",
    "OUTCOME_LEADS",
    "OUTCOME_SALES",
    "OUTCOME_APP_PROMOTION",
  ]),
  categories: Schema.Array(
    Schema.Literals([
      "NONE",
      "EMPLOYMENT",
      "HOUSING",
      "CREDIT",
      "ISSUES_ELECTIONS_POLITICS",
      "ONLINE_GAMBLING_AND_GAMING",
      "FINANCIAL_PRODUCTS_SERVICES",
    ])
  ).check(Schema.isMinLength(1), Schema.isMaxLength(6)),
  categoryCountries: Schema.Array(
    Schema.String.check(Schema.isPattern(/^[A-Z]{2}$/))
  ).check(Schema.isMaxLength(100)),
}).check(
  Schema.makeFilter(
    ({ categories, categoryCountries }) =>
      new Set(categories).size === categories.length &&
      new Set(categoryCountries).size === categoryCountries.length &&
      (categories.includes("NONE")
        ? categories.length === 1 && !categoryCountries.length
        : categoryCountries.length > 0)
  )
);
export const MetaCampaignPreview = Schema.Struct({
  draft: MetaCampaignDraft,
  revision: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/)),
  status: Schema.Literal("PAUSED"),
  validationOnly: Schema.Literal(true),
  buyingType: Schema.Literal("AUCTION"),
  bidStrategy: Schema.Literal("LOWEST_COST_WITHOUT_CAP"),
  timeZone: Schema.NonEmptyString,
});
export const MetaCampaignKey = Schema.Struct({
  ...MetaDisconnect.fields,
  revision: MetaCampaignPreview.fields.revision,
});
export const CreatePausedMetaCampaign = Schema.Struct({
  ...MetaCampaignKey.fields,
  action: Schema.Literal("CREATE_PAUSED"),
  draft: MetaCampaignDraft,
});
export const MetaCampaignState = Schema.Union([
  Schema.Struct({
    ...MetaCampaignKey.fields,
    phase: Schema.Literals(["previewed", "creating", "uncertain"]),
  }),
  Schema.Struct({
    ...MetaCampaignKey.fields,
    phase: Schema.Literal("paused"),
    campaignId: Schema.String.check(Schema.isPattern(/^[1-9][0-9]{0,24}$/)),
    confirmedAt: Schema.NonEmptyString,
  }),
]);
const budgetKey = { ...MetaCampaignKey.fields, approvalId: MetaAttemptId };
const budgetTerms = {
  ...budgetKey,
  campaignId: Schema.String.check(Schema.isPattern(/^[1-9][0-9]{0,24}$/)),
  currency: MetaCampaignDraft.fields.currency,
  lifetimeBudgetMinor: MetaCampaignDraft.fields.lifetimeBudgetMinor,
};
export const ApproveMetaBudget = Schema.Struct({
  ...budgetTerms,
  action: Schema.Literal("APPROVE_BUDGET"),
});
export const RevokeMetaBudget = Schema.Struct({
  ...budgetKey,
  action: Schema.Literal("REVOKE_BUDGET"),
});
export const MetaBudgetDecision = Schema.Struct({
  ...budgetTerms,
  status: Schema.Literals(["approved", "revoked", "expired"]),
  approvedAt: Schema.NonEmptyString,
  approvedBy: Schema.NonEmptyString,
  expiresAt: Schema.NonEmptyString,
  revokedAt: Schema.NullOr(Schema.NonEmptyString),
  revokedBy: Schema.NullOr(Schema.NonEmptyString),
});
export const MetaBudgetAuditRequest = Schema.Struct({
  ...MetaCampaignKey.fields,
  after: Schema.optional(MetaAttemptId),
  limit: Schema.optional(
    Schema.Int.check(
      Schema.isGreaterThanOrEqualTo(1),
      Schema.isLessThanOrEqualTo(25)
    )
  ),
});
export const MetaBudgetAudit = Schema.Struct({
  ...MetaCampaignKey.fields,
  campaignId: budgetTerms.campaignId,
  entries: Schema.Array(MetaBudgetDecision).check(Schema.isMaxLength(25)),
  nextCursor: Schema.NullOr(MetaAttemptId),
});
export const MetaBudgetReview = Schema.Struct({
  ...MetaCampaignKey.fields,
  campaignId: budgetTerms.campaignId,
  draft: MetaCampaignDraft,
  timeZone: Schema.NonEmptyString,
  latest: Schema.NullOr(MetaBudgetDecision),
});
export const MetaHistoryRequest = Schema.Struct({
  ...MetaDisconnect.fields,
  after: Schema.optional(MetaCampaignKey.fields.revision),
});
export const MetaCampaignHistory = Schema.Struct({
  items: Schema.Array(
    Schema.Struct({
      state: MetaCampaignState,
      name: MetaCampaignDraft.fields.name,
      currency: MetaCampaignDraft.fields.currency,
      lifetimeBudgetMinor: MetaCampaignDraft.fields.lifetimeBudgetMinor,
      requestedAt: Schema.NonEmptyString,
    })
  ).check(Schema.isMaxLength(25)),
  nextCursor: Schema.NullOr(MetaCampaignKey.fields.revision),
});
export const MetaInventoryRequest = Schema.Struct({
  ...MetaDisconnect.fields,
  cursor: Schema.optional(cursor),
});
const inventoryPage = {
  accountId: MetaAccountId,
  fetchedAt: Schema.NonEmptyString,
  nextCursor: Schema.NullOr(cursor),
};
export const MetaPixelId = Schema.String.check(
  Schema.isPattern(/^[1-9][0-9]{0,24}$/)
);
export const MetaPixelLink = Schema.Struct({
  ...MetaDisconnect.fields,
  pixelId: MetaPixelId,
  pixelRevision: MetaAttemptId,
});
export const MetaConversionKey = Schema.Struct({
  ...MetaPixelLink.fields,
  eventId: ConversionEventId,
});
const webEvent = {
  ...MetaConversionKey.fields,
  ...conversionFields,
  eventName: Schema.Literals(["Purchase", "Lead"]),
  adPersonalization: Schema.Literal("granted"),
  email: Schema.String.check(
    Schema.isMaxLength(320),
    Schema.isPattern(/^[ ]*[^@\s]+@[^@\s]+\.[^@\s]+[ ]*$/)
  ),
  sourceUrl: Schema.NonEmptyString.check(Schema.isMaxLength(2048)),
  userAgent: Schema.String.check(Schema.isPattern(/^[!-~][ -~]{0,1023}$/)),
};
export const MetaConversionEvent = Schema.Union([
  Schema.Struct({
    ...webEvent,
    action: Schema.Literal("SEND_TEST_EVENT"),
    testEventCode: Schema.String.check(
      Schema.isPattern(/^[a-zA-Z0-9_-]{1,128}$/)
    ),
  }),
  Schema.Struct({ ...webEvent, action: Schema.Literal("SUBMIT_CONVERSION") }),
]);
export const MetaConversionStatus = Schema.Struct({
  ...MetaConversionKey.fields,
  eventName: webEvent.eventName,
  phase: Schema.Literals(["sending", "accepted", "rejected", "uncertain"]),
  test: Schema.Boolean,
  attempts: Schema.Int,
  submittedAt: Schema.NonEmptyString,
});
export const MetaConversionHistory = Schema.Struct({
  ...MetaPixelLink.fields,
  cursor: Schema.optional(cursor),
  limit: Schema.optional(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 25 }))
  ),
});
export const MetaPixelPage = Schema.Struct({
  ...inventoryPage,
  pixels: Schema.Array(
    Schema.Struct({ id: MetaPixelId, name: Schema.NullOr(Schema.String) })
  ).check(Schema.isMaxLength(25)),
});
const deliverySettings = {
  name: Schema.NullOr(Schema.String),
  status: Schema.NonEmptyString,
  effectiveStatus: Schema.NonEmptyString,
  dailyBudgetMinor: Schema.NullOr(AdvertisingCount),
  lifetimeBudgetMinor: Schema.NullOr(AdvertisingCount),
};
export const MetaCampaignPage = Schema.Struct({
  ...inventoryPage,
  currency: MetaCampaignDraft.fields.currency,
  campaigns: Schema.Array(
    Schema.Struct({
      id: Schema.NonEmptyString,
      ...deliverySettings,
      objective: Schema.NullOr(Schema.String),
      buyingType: Schema.NullOr(Schema.String),
      bidStrategy: Schema.NullOr(Schema.String),
    })
  ).check(Schema.isMaxLength(25)),
});
export const MetaAdSetPage = Schema.Struct({
  ...inventoryPage,
  currency: MetaCampaignDraft.fields.currency,
  adSets: Schema.Array(
    Schema.Struct({
      id: Schema.NonEmptyString,
      campaignId: Schema.NonEmptyString,
      ...deliverySettings,
      optimizationGoal: Schema.NullOr(Schema.String),
      billingEvent: Schema.NullOr(Schema.String),
      countries: Schema.NullOr(Schema.Array(Schema.NonEmptyString)),
      publisherPlatforms: Schema.NullOr(Schema.Array(Schema.NonEmptyString)),
    })
  ).check(Schema.isMaxLength(25)),
});
const creative = Schema.Struct({
  id: Schema.NonEmptyString,
  name: Schema.NullOr(Schema.String),
  status: Schema.NullOr(Schema.String),
  objectType: Schema.NullOr(Schema.String),
});
export const MetaCreativePage = Schema.Struct({
  ...inventoryPage,
  creatives: Schema.Array(creative).check(Schema.isMaxLength(25)),
});
export const MetaAdPage = Schema.Struct({
  ...inventoryPage,
  ads: Schema.Array(
    Schema.Struct({
      id: Schema.NonEmptyString,
      campaignId: Schema.NonEmptyString,
      adSetId: Schema.NonEmptyString,
      name: Schema.NullOr(Schema.String),
      status: Schema.NonEmptyString,
      effectiveStatus: Schema.NonEmptyString,
      creative: Schema.NullOr(creative),
    })
  ).check(Schema.isMaxLength(25)),
});
const reportRange = {
  level: Schema.Literals(["account", "campaign", "adset", "ad"]),
  ...advertisingPeriod,
};
export const MetaReportRequest = Schema.Struct({
  ...MetaDisconnect.fields,
  ...reportRange,
  cursor: Schema.optional(cursor),
}).check(Schema.makeFilter((value) => value.since <= value.until));
export const MetaDecimal = Schema.String.check(
  Schema.isPattern(/^(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/)
);
export const MetaSpend = MetaDecimal;
export const MetaActionType = Schema.NonEmptyString.check(
  Schema.isMaxLength(512)
);
export const MetaReportPage = Schema.Struct({
  ...reportRange,
  accountId: MetaAccountId,
  currency: Schema.NonEmptyString,
  timeZone: Schema.NonEmptyString,
  fetchedAt: Schema.NonEmptyString,
  rows: Schema.Array(
    Schema.Struct({
      id: Schema.NonEmptyString,
      date: Schema.optional(AdvertisingDay),
      name: Schema.NullOr(Schema.String),
      campaignId: Schema.NullOr(Schema.String),
      adSetId: Schema.NullOr(Schema.String),
      spend: Schema.NullOr(MetaSpend),
      impressions: Schema.NullOr(AdvertisingCount),
      clicks: Schema.NullOr(AdvertisingCount),
      attributionSetting: Schema.NullOr(Schema.String),
      actions: Schema.NullOr(
        Schema.Array(
          Schema.Struct({
            type: MetaActionType,
            count: Schema.NullOr(MetaDecimal),
            value: Schema.NullOr(MetaDecimal),
          })
        )
      ),
    })
  ).check(Schema.isMaxLength(25)),
  nextCursor: Schema.NullOr(cursor),
});
export const MetaLinkedPage = Schema.Struct({
  accounts: Schema.Array(
    Schema.Struct({
      ...MetaAccount.fields,
      mode: MetaAccessMode,
      grantId: MetaAttemptId,
      expiresAt: Schema.NonEmptyString,
      access: Schema.Literals(["connected", "retired", "expired"]),
    })
  ).check(Schema.isMaxLength(25)),
  nextCursor: Schema.NullOr(MetaAccountId),
});
export const MetaPage = Schema.Struct({
  accounts: Schema.Array(MetaAccount).check(Schema.isMaxLength(25)),
  nextCursor: Schema.NullOr(cursor),
});
export const MetaCompletion = Schema.Struct({
  ...attempt,
  ...MetaReceipt.fields,
});
// The browser forwards the callback once. Codes and proofs never enter API URLs.
export const MetaAdsGroup = HttpApiGroup.make("metaAds")
  .add(
    HttpApiEndpoint.post("metaPixelStatus", "/pixels/status", {
      ...common,
      payload: MetaDisconnect,
      success: Schema.NullOr(MetaPixelLink),
    }),
    HttpApiEndpoint.post("revokeMetaPixel", "/pixels/revoke", {
      ...common,
      payload: MetaPixelLink,
      success: Schema.Struct({ revoked: Schema.Boolean }),
    }),
    HttpApiEndpoint.post("submitMetaConversion", "/conversions/submit", {
      ...common,
      payload: MetaConversionEvent,
      success: MetaConversionStatus,
    }),
    HttpApiEndpoint.post("metaConversionStatus", "/conversions/status", {
      ...common,
      payload: MetaConversionKey,
      success: MetaConversionStatus,
    }),
    HttpApiEndpoint.post("metaConversionHistory", "/conversions/history", {
      ...common,
      payload: MetaConversionHistory,
      success: Schema.Struct({
        events: Schema.Array(MetaConversionStatus).check(
          Schema.isMaxLength(25)
        ),
        nextCursor: Schema.NullOr(cursor),
      }),
    }),
    HttpApiEndpoint.post("pixels", "/pixels", {
      ...common,
      payload: MetaInventoryRequest,
      success: MetaPixelPage,
    }),
    HttpApiEndpoint.post("auditMetaBudget", "/campaigns/budget/audit", {
      ...common,
      payload: MetaBudgetAuditRequest,
      success: MetaBudgetAudit,
    }),
    HttpApiEndpoint.post("reviewMetaBudget", "/campaigns/budget/review", {
      ...common,
      payload: MetaCampaignKey,
      success: MetaBudgetReview,
    }),
    HttpApiEndpoint.post("approveMetaBudget", "/campaigns/budget/approve", {
      ...common,
      payload: ApproveMetaBudget,
      success: MetaBudgetDecision,
    }),
    HttpApiEndpoint.post("revokeMetaBudget", "/campaigns/budget/revoke", {
      ...common,
      payload: RevokeMetaBudget,
      success: MetaBudgetDecision,
    }),
    HttpApiEndpoint.post("metaCampaignHistory", "/campaigns/history", {
      ...common,
      payload: MetaHistoryRequest,
      success: MetaCampaignHistory,
    }),
    HttpApiEndpoint.post(
      "createPausedMetaCampaign",
      "/campaigns/create-paused",
      {
        ...common,
        payload: CreatePausedMetaCampaign,
        success: MetaCampaignState,
      }
    ),
    HttpApiEndpoint.post("metaCampaignStatus", "/campaigns/status", {
      ...common,
      payload: MetaCampaignKey,
      success: MetaCampaignState,
    }),
    HttpApiEndpoint.post("reconcileMetaCampaign", "/campaigns/reconcile", {
      ...common,
      payload: MetaCampaignKey,
      success: MetaCampaignState,
    }),
    HttpApiEndpoint.post("previewMetaCampaign", "/campaigns/preview", {
      ...common,
      payload: MetaCampaignDraft,
      success: MetaCampaignPreview,
    }),
    HttpApiEndpoint.post("ads", "/ads", {
      ...common,
      payload: MetaInventoryRequest,
      success: MetaAdPage,
    }),
    HttpApiEndpoint.post("campaigns", "/campaigns", {
      ...common,
      payload: MetaInventoryRequest,
      success: MetaCampaignPage,
    }),
    HttpApiEndpoint.post("adSets", "/ad-sets", {
      ...common,
      payload: MetaInventoryRequest,
      success: MetaAdSetPage,
    }),
    HttpApiEndpoint.post("creatives", "/creatives", {
      ...common,
      payload: MetaInventoryRequest,
      success: MetaCreativePage,
    }),
    HttpApiEndpoint.post("report", "/report", {
      ...common,
      payload: MetaReportRequest,
      success: MetaReportPage,
    }),
    HttpApiEndpoint.post("linked", "/linked", {
      ...common,
      payload: Schema.Struct({ after: Schema.optional(MetaAccountId) }),
      success: MetaLinkedPage,
    }),
    HttpApiEndpoint.post("disconnect", "/disconnect", {
      ...common,
      payload: MetaDisconnect,
      success: Schema.Struct({ disconnected: Schema.Boolean }),
    }),
    HttpApiEndpoint.post("start", "/start", {
      ...common,
      payload: Schema.Struct({ mode: Schema.optional(MetaAccessMode) }),
      success: MetaStart,
    }),
    HttpApiEndpoint.post("status", "/status", {
      ...common,
      payload: MetaProof,
      success: MetaStatus,
    }),
    HttpApiEndpoint.post("resume", "/resume", {
      ...common,
      payload: MetaProof,
      success: MetaStatus,
    }),
    HttpApiEndpoint.post("accounts", "/accounts", {
      ...common,
      payload: MetaPageRequest,
      success: MetaPage,
    }),
    HttpApiEndpoint.post("complete", "/complete", {
      ...common,
      payload: MetaCompletion,
      success: MetaReceipt,
    }),
    HttpApiEndpoint.post("cancel", "/cancel", {
      ...common,
      payload: MetaProof,
      success: Schema.Struct({ phase: Schema.Literal("cancelled") }),
    }),
    HttpApiEndpoint.post("callback", "/callback", {
      ...common,
      payload: MetaCallback,
      success: MetaStatus,
    })
  )
  .annotate(HttpApi.PayloadParseOptions, { onExcessProperty: "error" })
  .annotate(HttpApi.RedactedNames, {
    query: ["code", "proof", "state", "cursor"],
  })
  .middleware(Authentication)
  .prefix("/v1/workspaces/:workspaceId/advertising/meta");

// Private until the advertising migration is released.
export const MetaConsentApi = HttpApi.make("metaConsent").add(MetaAdsGroup);
