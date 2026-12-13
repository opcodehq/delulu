import { Schema } from "effect";
import { HttpApi, HttpApiEndpoint, HttpApiGroup } from "effect/http-api";
import {
  ConflictErrorResponse,
  ForbiddenErrorResponse,
  NotFoundErrorResponse,
  ProviderUnavailableErrorResponse,
  ValidationErrorResponse,
} from "./errors";
import { Authentication } from "./middleware";

export const MetaAccountId = Schema.String.check(
  Schema.isPattern(/^act_[1-9][0-9]{0,24}$/)
);
export const MetaAttemptId = Schema.String.check(Schema.isUUID(4));
export const MetaReceipt = Schema.Struct({
  completionId: MetaAttemptId,
  accountIds: Schema.Array(MetaAccountId).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(25)
  ),
});

const nonce = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{43}$/));
export const MetaStart = Schema.Struct({
  attemptId: MetaAttemptId,
  proof: nonce,
  url: Schema.NonEmptyString,
  expiresAt: Schema.NonEmptyString,
});
const attempt = { attemptId: MetaAttemptId, proof: nonce };
export const MetaProof = Schema.Struct(attempt);
export const MetaCallback = Schema.Struct({
  ...attempt,
  state: nonce,
  code: Schema.NonEmptyString.check(Schema.isMaxLength(4096)),
});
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
const cursor = Schema.NonEmptyString.check(Schema.isMaxLength(32_768));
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
const common = {
  params: { workspaceId: Schema.NonEmptyString },
  error: [
    ConflictErrorResponse,
    ForbiddenErrorResponse,
    NotFoundErrorResponse,
    ValidationErrorResponse,
    ProviderUnavailableErrorResponse,
  ],
};
// The browser forwards the callback once. Codes and proofs never enter API URLs.
export const MetaAdsGroup = HttpApiGroup.make("metaAds")
  .add(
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
