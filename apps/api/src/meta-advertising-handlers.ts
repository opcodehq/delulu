import {
  ConflictError,
  ForbiddenError,
  ProviderUnavailableError,
  ValidationError,
} from "@delulu/contracts";
import {
  MetaConsentApi,
  type MetaProof,
} from "@delulu/contracts/meta-advertising";
import { CurrentAuth } from "@delulu/core";
import {
  acceptMetaCode,
  cancelMetaAds,
  completeMetaAds,
  disconnectMetaAccount,
  listLinkedMetaAccounts,
  listMetaAccounts,
  metaAdCreatives,
  metaAdsReport,
  metaAdsStatus,
  resumeMetaAds,
  startMetaAds,
} from "@delulu/services/private-meta-advertising";
import { Effect, Layer } from "effect";
import { HttpEffect, HttpServerResponse } from "effect/http";
import { HttpApiBuilder } from "effect/http-api";
import { AuthenticationLive } from "./auth-middleware";

function failure(error: Effect.Error<ReturnType<typeof startMetaAds>>) {
  if (error._tag === "NotFoundError" || error._tag === "ForbiddenError") {
    return error;
  }
  if (error._tag === "MetaAdsError") {
    switch (error.reason) {
      case "denied":
        return new ForbiddenError({
          message: "Meta advertising access denied",
        });
      case "invalid":
        return new ValidationError({
          message: "Invalid advertising authorization data",
          issues: [],
        });
      case "conflict":
      case "expired":
      case "uncertain":
        return new ConflictError({
          message: "Check authorization status before continuing",
          resource: "meta_ad_attempt",
        });
      default:
        break;
    }
  }
  return new ProviderUnavailableError({
    message: "Check authorization status before retrying",
    provider: "meta_ads",
    retryable: false,
  });
}

const session = Effect.fnUntraced(function* (params: { workspaceId: string }) {
  yield* HttpEffect.appendPreResponseHandler((_, response) =>
    Effect.succeed(
      HttpServerResponse.setHeader(response, "cache-control", "no-store")
    )
  );
  return { auth: yield* CurrentAuth, workspaceId: params.workspaceId };
});
const attempt = Effect.fnUntraced(function* (
  params: { workspaceId: string },
  payload: typeof MetaProof.Type
) {
  return {
    ...(yield* session(params)),
    attemptId: payload.attemptId,
    proof: payload.proof,
  };
});
export const MetaConsentHandlers = HttpApiBuilder.group(
  MetaConsentApi,
  "metaAds",
  (handlers) =>
    handlers
      .handle(
        "creatives",
        Effect.fnUntraced(function* ({ params, payload }) {
          return yield* metaAdCreatives(yield* session(params), payload).pipe(
            Effect.mapError(failure)
          );
        })
      )
      .handle(
        "report",
        Effect.fnUntraced(function* ({ params, payload }) {
          return yield* metaAdsReport(yield* session(params), payload).pipe(
            Effect.mapError(failure)
          );
        })
      )
      .handle(
        "linked",
        Effect.fnUntraced(function* ({ params, payload }) {
          return yield* listLinkedMetaAccounts(
            yield* session(params),
            payload.after
          ).pipe(Effect.mapError(failure));
        })
      )
      .handle(
        "disconnect",
        Effect.fnUntraced(function* ({ params, payload }) {
          return yield* disconnectMetaAccount(
            yield* session(params),
            payload
          ).pipe(Effect.mapError(failure));
        })
      )
      .handle(
        "start",
        Effect.fnUntraced(function* ({ params }) {
          return yield* startMetaAds(yield* session(params)).pipe(
            Effect.mapError(failure)
          );
        })
      )
      .handle(
        "callback",
        Effect.fnUntraced(function* ({ params, payload }) {
          return yield* acceptMetaCode(
            yield* attempt(params, payload),
            payload.state,
            payload.code
          ).pipe(Effect.mapError(failure));
        })
      )
      .handle(
        "status",
        Effect.fnUntraced(function* ({ params, payload }) {
          return yield* metaAdsStatus(yield* attempt(params, payload)).pipe(
            Effect.mapError(failure)
          );
        })
      )
      .handle(
        "resume",
        Effect.fnUntraced(function* ({ params, payload }) {
          return yield* resumeMetaAds(yield* attempt(params, payload)).pipe(
            Effect.mapError(failure)
          );
        })
      )
      .handle(
        "accounts",
        Effect.fnUntraced(function* ({ params, payload }) {
          return yield* listMetaAccounts(
            yield* attempt(params, payload),
            payload.cursor
          ).pipe(Effect.mapError(failure));
        })
      )
      .handle(
        "complete",
        Effect.fnUntraced(function* ({ params, payload }) {
          return yield* completeMetaAds(yield* attempt(params, payload), {
            completionId: payload.completionId,
            accountIds: payload.accountIds,
          }).pipe(Effect.mapError(failure));
        })
      )
      .handle(
        "cancel",
        Effect.fnUntraced(function* ({ params, payload }) {
          return yield* cancelMetaAds(yield* attempt(params, payload)).pipe(
            Effect.mapError(failure)
          );
        })
      )
).pipe(Layer.provide(AuthenticationLive));
