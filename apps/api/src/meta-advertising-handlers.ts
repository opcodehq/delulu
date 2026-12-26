import { MetaConsentApi } from "@delulu/contracts/meta-advertising";
import { AdvertisingApps } from "@delulu/services";
import {
  acceptMetaCode,
  approveMetaBudget,
  auditMetaBudget,
  cancelMetaAds,
  completeMetaAds,
  createPausedMetaCampaign,
  disconnectMetaAccount,
  ensureMetaApp,
  listLinkedMetaAccounts,
  listMetaAccounts,
  metaAdCreatives,
  metaAdInventory,
  metaAdPixels,
  metaAdSets,
  metaAdsReport,
  metaAdsStatus,
  metaCampaignHistory,
  metaCampaignInventory,
  metaCampaignStatus,
  metaConversionHistory,
  metaConversionStatus,
  metaPixelStatus,
  previewMetaCampaign,
  reconcileMetaCampaign,
  resumeMetaAds,
  reviewMetaBudget,
  revokeMetaBudget,
  revokeMetaPixel,
  startMetaAds,
  submitMetaConversion,
} from "@delulu/services/private-meta-advertising";
import { Effect, Layer } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import { advertisingFailure, attempt, session } from "./advertising-http";
import { AuthenticationLive } from "./auth-middleware";

const failure = advertisingFailure("meta_ads");
export const MetaConsentHandlers = HttpApiBuilder.group(
  MetaConsentApi,
  "metaAds",
  (handlers) =>
    handlers
      .handle(
        "metaConversionHistory",
        Effect.fnUntraced(function* ({ params, payload }) {
          return yield* metaConversionHistory(
            yield* session(params),
            payload
          ).pipe(Effect.mapError(failure));
        })
      )
      .handle(
        "metaConversionStatus",
        Effect.fnUntraced(function* ({ params, payload }) {
          return yield* metaConversionStatus(
            yield* session(params),
            payload
          ).pipe(Effect.mapError(failure));
        })
      )
      .handle(
        "submitMetaConversion",
        Effect.fnUntraced(function* ({ params, payload }) {
          return yield* submitMetaConversion(
            yield* session(params),
            payload
          ).pipe(Effect.mapError(failure));
        })
      )
      .handle(
        "revokeMetaPixel",
        Effect.fnUntraced(function* ({ params, payload }) {
          return yield* revokeMetaPixel(yield* session(params), payload).pipe(
            Effect.mapError(failure)
          );
        })
      )
      .handle(
        "metaPixelStatus",
        Effect.fnUntraced(function* ({ params, payload }) {
          return yield* metaPixelStatus(yield* session(params), payload).pipe(
            Effect.mapError(failure)
          );
        })
      )
      .handle(
        "pixels",
        Effect.fnUntraced(function* ({ params, payload }) {
          return yield* metaAdPixels(yield* session(params), payload).pipe(
            Effect.mapError(failure)
          );
        })
      )
      .handle(
        "auditMetaBudget",
        Effect.fnUntraced(function* ({ params, payload }) {
          return yield* auditMetaBudget(yield* session(params), payload).pipe(
            Effect.mapError(failure)
          );
        })
      )
      .handle(
        "reviewMetaBudget",
        Effect.fnUntraced(function* ({ params, payload }) {
          return yield* reviewMetaBudget(yield* session(params), payload).pipe(
            Effect.mapError(failure)
          );
        })
      )
      .handle(
        "approveMetaBudget",
        Effect.fnUntraced(function* ({ params, payload }) {
          return yield* approveMetaBudget(yield* session(params), payload).pipe(
            Effect.mapError(failure)
          );
        })
      )
      .handle(
        "revokeMetaBudget",
        Effect.fnUntraced(function* ({ params, payload }) {
          return yield* revokeMetaBudget(yield* session(params), payload).pipe(
            Effect.mapError(failure)
          );
        })
      )
      .handle(
        "metaCampaignHistory",
        Effect.fnUntraced(function* ({ params, payload }) {
          return yield* metaCampaignHistory(
            yield* session(params),
            payload
          ).pipe(Effect.mapError(failure));
        })
      )
      .handle(
        "createPausedMetaCampaign",
        Effect.fnUntraced(function* ({ params, payload }) {
          return yield* createPausedMetaCampaign(
            yield* session(params),
            payload
          ).pipe(Effect.mapError(failure));
        })
      )
      .handle(
        "metaCampaignStatus",
        Effect.fnUntraced(function* ({ params, payload }) {
          return yield* metaCampaignStatus(
            yield* session(params),
            payload
          ).pipe(Effect.mapError(failure));
        })
      )
      .handle(
        "reconcileMetaCampaign",
        Effect.fnUntraced(function* ({ params, payload }) {
          return yield* reconcileMetaCampaign(
            yield* session(params),
            payload
          ).pipe(Effect.mapError(failure));
        })
      )
      .handle(
        "previewMetaCampaign",
        Effect.fnUntraced(function* ({ params, payload }) {
          return yield* previewMetaCampaign(
            yield* session(params),
            payload
          ).pipe(Effect.mapError(failure));
        })
      )
      .handle(
        "ads",
        Effect.fnUntraced(function* ({ params, payload }) {
          return yield* metaAdInventory(yield* session(params), payload).pipe(
            Effect.mapError(failure)
          );
        })
      )
      .handle(
        "campaigns",
        Effect.fnUntraced(function* ({ params, payload }) {
          return yield* metaCampaignInventory(
            yield* session(params),
            payload
          ).pipe(Effect.mapError(failure));
        })
      )
      .handle(
        "adSets",
        Effect.fnUntraced(function* ({ params, payload }) {
          return yield* metaAdSets(yield* session(params), payload).pipe(
            Effect.mapError(failure)
          );
        })
      )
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
        Effect.fnUntraced(function* ({ params, payload }) {
          const input = yield* session(params);
          const { meta } = yield* AdvertisingApps;
          return yield* Effect.gen(function* () {
            if (meta) {
              yield* ensureMetaApp(input, meta);
            }
            return yield* startMetaAds(input, payload.mode);
          }).pipe(Effect.mapError(failure));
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
