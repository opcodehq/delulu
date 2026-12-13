import {
  AdvertisingCount,
  AdvertisingDay,
} from "@delulu/core/domain/advertising";
import { Schema } from "effect";
import { HttpApi, HttpApiEndpoint, HttpApiGroup } from "effect/http-api";
import {
  AdvertisingAttemptId,
  AdvertisingCallback,
  AdvertisingProof,
  AdvertisingStart,
  common,
  cursor,
} from "./advertising";
import { Authentication } from "./middleware";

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
export const MetaCreativeRequest = Schema.Struct({
  ...MetaDisconnect.fields,
  cursor: Schema.optional(cursor),
});
export const MetaCreativePage = Schema.Struct({
  accountId: MetaAccountId,
  fetchedAt: Schema.NonEmptyString,
  creatives: Schema.Array(
    Schema.Struct({
      id: Schema.NonEmptyString,
      name: Schema.NullOr(Schema.String),
      status: Schema.NullOr(Schema.String),
      objectType: Schema.NullOr(Schema.String),
    })
  ).check(Schema.isMaxLength(25)),
  nextCursor: Schema.NullOr(cursor),
});
const reportRange = {
  level: Schema.Literals(["account", "campaign", "adset", "ad"]),
  since: AdvertisingDay,
  until: AdvertisingDay,
};
export const MetaReportRequest = Schema.Struct({
  ...MetaDisconnect.fields,
  ...reportRange,
  cursor: Schema.optional(cursor),
}).check(Schema.makeFilter((value) => value.since <= value.until));
export const MetaSpend = Schema.String.check(
  Schema.isPattern(/^(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/)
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
      name: Schema.NullOr(Schema.String),
      campaignId: Schema.NullOr(Schema.String),
      adSetId: Schema.NullOr(Schema.String),
      spend: Schema.NullOr(MetaSpend),
      impressions: Schema.NullOr(AdvertisingCount),
      clicks: Schema.NullOr(AdvertisingCount),
      attributionSetting: Schema.NullOr(Schema.String),
    })
  ).check(Schema.isMaxLength(25)),
  nextCursor: Schema.NullOr(cursor),
});
export const MetaLinkedPage = Schema.Struct({
  accounts: Schema.Array(
    Schema.Struct({
      ...MetaAccount.fields,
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
    HttpApiEndpoint.post("creatives", "/creatives", {
      ...common,
      payload: MetaCreativeRequest,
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
      payload: Schema.Struct({}),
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
