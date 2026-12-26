import { ProviderUnavailableError } from "@delulu/contracts";
import { GoogleConsentApi } from "@delulu/contracts/google-advertising";
import { AdvertisingApps } from "@delulu/services";
import {
  acceptGoogleAdsCode,
  activateGoogleSearch,
  approveGoogleSpend,
  auditGoogleSpend,
  cancelGoogleAds,
  completeGoogleAds,
  createPausedSearch,
  disconnectGoogleAds,
  ensureGoogleAdsApp,
  googleAdsStatus,
  googleConversionHistory,
  googleConversionStatus,
  inspectGoogleAdsRoot,
  listGoogleAdsClients,
  listGoogleAdsRoots,
  listLinkedGoogleAds,
  pauseGoogleSearch,
  previewGoogleSearch,
  readLinkedGoogleAds,
  reconcileGoogleChange,
  reconcileSearch,
  reviewGoogleSpend,
  revokeGoogleSpend,
  searchHistory,
  searchStatus,
  startGoogleAds,
  submitGoogleConversion,
  validateGoogleConversion,
} from "@delulu/services/private-google-advertising";
import { Effect, Layer } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import { advertisingFailure, attempt, session } from "./advertising-http";
import { AuthenticationLive } from "./auth-middleware";

const failure = advertisingFailure("google_ads");
const unexpectedPage = () =>
  new ProviderUnavailableError({
    message: "Unexpected Google Ads response",
    provider: "google_ads",
    retryable: false,
  });

export const GoogleConsentHandlers = HttpApiBuilder.group(
  GoogleConsentApi,
  "googleAds",
  (handlers) =>
    handlers
      .handle(
        "createPausedSearch",
        Effect.fnUntraced(function* ({ params, payload }) {
          return yield* createPausedSearch(
            yield* session(params),
            payload
          ).pipe(Effect.mapError(failure));
        })
      )
      .handle(
        "auditGoogleSpend",
        Effect.fnUntraced(function* ({ params, payload }) {
          return yield* auditGoogleSpend(yield* session(params), payload).pipe(
            Effect.mapError(failure)
          );
        })
      )
      .handle(
        "reviewGoogleSpend",
        Effect.fnUntraced(function* ({ params, payload }) {
          return yield* reviewGoogleSpend(yield* session(params), payload).pipe(
            Effect.mapError(failure)
          );
        })
      )
      .handle(
        "approveGoogleSpend",
        Effect.fnUntraced(function* ({ params, payload }) {
          return yield* approveGoogleSpend(
            yield* session(params),
            payload
          ).pipe(Effect.mapError(failure));
        })
      )
      .handle(
        "revokeGoogleSpend",
        Effect.fnUntraced(function* ({ params, payload }) {
          return yield* revokeGoogleSpend(yield* session(params), payload).pipe(
            Effect.mapError(failure)
          );
        })
      )
      .handle(
        "activateGoogleSearch",
        Effect.fnUntraced(function* ({ params, payload }) {
          return yield* activateGoogleSearch(
            yield* session(params),
            payload
          ).pipe(Effect.mapError(failure));
        })
      )
      .handle(
        "pauseGoogleSearch",
        Effect.fnUntraced(function* ({ params, payload }) {
          return yield* pauseGoogleSearch(yield* session(params), payload).pipe(
            Effect.mapError(failure)
          );
        })
      )
      .handle(
        "reconcileGoogleChange",
        Effect.fnUntraced(function* ({ params, payload }) {
          return yield* reconcileGoogleChange(
            yield* session(params),
            payload
          ).pipe(Effect.mapError(failure));
        })
      )
      .handle(
        "searchHistory",
        Effect.fnUntraced(function* ({ params, payload }) {
          return yield* searchHistory(yield* session(params), payload).pipe(
            Effect.mapError(failure)
          );
        })
      )
      .handle(
        "searchStatus",
        Effect.fnUntraced(function* ({ params, payload }) {
          return yield* searchStatus(yield* session(params), payload).pipe(
            Effect.mapError(failure)
          );
        })
      )
      .handle(
        "reconcileSearch",
        Effect.fnUntraced(function* ({ params, payload }) {
          return yield* reconcileSearch(yield* session(params), payload).pipe(
            Effect.mapError(failure)
          );
        })
      )
      .handle(
        "previewSearch",
        Effect.fnUntraced(function* ({ params, payload }) {
          return yield* previewGoogleSearch(
            yield* session(params),
            payload
          ).pipe(Effect.mapError(failure));
        })
      )
      .handle(
        "start",
        Effect.fnUntraced(function* ({ params, payload }) {
          const input = yield* session(params);
          const { google } = yield* AdvertisingApps;
          return yield* Effect.gen(function* () {
            if (google) {
              yield* ensureGoogleAdsApp(input, google);
            }
            return yield* startGoogleAds(input, payload.measurement);
          }).pipe(Effect.mapError(failure));
        })
      )
      .handle(
        "callback",
        Effect.fnUntraced(function* ({ params, payload }) {
          return yield* acceptGoogleAdsCode(
            yield* attempt(params, payload),
            payload.state,
            payload.code
          ).pipe(Effect.mapError(failure));
        })
      )
      .handle(
        "status",
        Effect.fnUntraced(function* ({ params, payload }) {
          return yield* googleAdsStatus(yield* attempt(params, payload)).pipe(
            Effect.mapError(failure)
          );
        })
      )
      .handle(
        "cancel",
        Effect.fnUntraced(function* ({ params, payload }) {
          return yield* cancelGoogleAds(yield* attempt(params, payload)).pipe(
            Effect.mapError(failure)
          );
        })
      )
      .handle(
        "roots",
        Effect.fnUntraced(function* ({ params, payload }) {
          return yield* listGoogleAdsRoots(
            yield* attempt(params, payload)
          ).pipe(Effect.mapError(failure));
        })
      )
      .handle(
        "inspect",
        Effect.fnUntraced(function* ({ params, payload }) {
          return yield* inspectGoogleAdsRoot(
            yield* attempt(params, payload),
            payload.rootId
          ).pipe(Effect.mapError(failure));
        })
      )
      .handle(
        "clients",
        Effect.fnUntraced(function* ({ params, payload }) {
          return yield* listGoogleAdsClients(
            yield* attempt(params, payload),
            payload.rootId,
            payload.cursor
          ).pipe(Effect.mapError(failure));
        })
      )
      .handle(
        "complete",
        Effect.fnUntraced(function* ({ params, payload }) {
          return yield* completeGoogleAds(
            yield* attempt(params, payload),
            payload
          ).pipe(Effect.mapError(failure));
        })
      )
      .handle(
        "linked",
        Effect.fnUntraced(function* ({ params, payload }) {
          return yield* listLinkedGoogleAds(
            yield* session(params),
            payload.after
          ).pipe(Effect.mapError(failure));
        })
      )
      .handle(
        "disconnect",
        Effect.fnUntraced(function* ({ params, payload }) {
          return yield* disconnectGoogleAds(
            yield* session(params),
            payload
          ).pipe(Effect.mapError(failure));
        })
      )
      .handle(
        "report",
        Effect.fnUntraced(function* ({ params, payload }) {
          const page = yield* readLinkedGoogleAds(
            yield* session(params),
            payload,
            payload,
            payload.cursor
          ).pipe(Effect.mapError(failure));
          if (!("rows" in page)) {
            return yield* unexpectedPage();
          }
          return page;
        })
      )
      .handle(
        "deliverySettings",
        Effect.fnUntraced(function* ({ params, payload }) {
          const page = yield* readLinkedGoogleAds(
            yield* session(params),
            payload,
            payload.kind,
            payload.cursor
          ).pipe(Effect.mapError(failure));
          if (!("items" in page) || page.kind !== payload.kind) {
            return yield* unexpectedPage();
          }
          return page;
        })
      )
      .handle(
        "campaigns",
        Effect.fnUntraced(function* ({ params, payload }) {
          const page = yield* readLinkedGoogleAds(
            yield* session(params),
            payload,
            "campaigns",
            payload.cursor
          ).pipe(Effect.mapError(failure));
          if (!("campaigns" in page)) {
            return yield* unexpectedPage();
          }
          return page;
        })
      )
      .handle(
        "validateGoogleConversion",
        Effect.fnUntraced(function* ({ params, payload }) {
          return yield* validateGoogleConversion(
            yield* session(params),
            payload
          ).pipe(Effect.mapError(failure));
        })
      )
      .handle(
        "submitGoogleConversion",
        Effect.fnUntraced(function* ({ params, payload }) {
          return yield* submitGoogleConversion(
            yield* session(params),
            payload
          ).pipe(Effect.mapError(failure));
        })
      )
      .handle(
        "googleConversionHistory",
        Effect.fnUntraced(function* ({ params, payload }) {
          return yield* googleConversionHistory(
            yield* session(params),
            payload
          ).pipe(Effect.mapError(failure));
        })
      )
      .handle(
        "googleConversionStatus",
        Effect.fnUntraced(function* ({ params, payload }) {
          return yield* googleConversionStatus(
            yield* session(params),
            payload
          ).pipe(Effect.mapError(failure));
        })
      )
      .handle(
        "conversionActions",
        Effect.fnUntraced(function* ({ params, payload }) {
          const page = yield* readLinkedGoogleAds(
            yield* session(params),
            payload,
            "conversionActions",
            payload.cursor
          ).pipe(Effect.mapError(failure));
          if (!("conversionActions" in page)) {
            return yield* unexpectedPage();
          }
          return page;
        })
      )
      .handle(
        "assets",
        Effect.fnUntraced(function* ({ params, payload }) {
          const page = yield* readLinkedGoogleAds(
            yield* session(params),
            payload,
            "assets",
            payload.cursor
          ).pipe(Effect.mapError(failure));
          if (!("assets" in page)) {
            return yield* unexpectedPage();
          }
          return page;
        })
      )
).pipe(Layer.provide(AuthenticationLive));
