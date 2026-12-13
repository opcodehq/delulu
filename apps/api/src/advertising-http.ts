import {
  ConflictError,
  ForbiddenError,
  ProviderUnavailableError,
  ValidationError,
} from "@delulu/contracts";
import type { AdvertisingProof } from "@delulu/contracts/advertising";
import { CurrentAuth } from "@delulu/core";
import type { startGoogleAds } from "@delulu/services/private-google-advertising";
import type { startMetaAds } from "@delulu/services/private-meta-advertising";
import { Effect } from "effect";
import { HttpEffect, HttpServerResponse } from "effect/http";
export function advertisingFailure(provider: "google_ads" | "meta_ads") {
  return (
    error:
      | Effect.Error<ReturnType<typeof startMetaAds>>
      | Effect.Error<ReturnType<typeof startGoogleAds>>
  ) => {
    if (error._tag === "NotFoundError" || error._tag === "ForbiddenError") {
      return error;
    }
    if (error._tag === "MetaAdsError" || error._tag === "GoogleAdsError") {
      switch (error.reason) {
        case "denied":
          return new ForbiddenError({
            message:
              provider === "meta_ads"
                ? "Meta advertising access denied"
                : "Google advertising access denied",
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
            resource:
              provider === "meta_ads" ? "meta_ad_attempt" : "google_ad_attempt",
          });
        default:
          break;
      }
    }
    return new ProviderUnavailableError({
      message: "Check authorization status before retrying",
      provider,
      retryable: false,
    });
  };
}
export const session = Effect.fnUntraced(function* (params: {
  workspaceId: string;
}) {
  yield* HttpEffect.appendPreResponseHandler((_, response) =>
    Effect.succeed(
      HttpServerResponse.setHeader(response, "cache-control", "no-store")
    )
  );
  return { auth: yield* CurrentAuth, workspaceId: params.workspaceId };
});
export const attempt = Effect.fnUntraced(function* (
  params: { workspaceId: string },
  payload: typeof AdvertisingProof.Type
) {
  return {
    ...(yield* session(params)),
    attemptId: payload.attemptId,
    proof: payload.proof,
  };
});
