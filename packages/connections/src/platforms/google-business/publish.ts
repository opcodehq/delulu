import {
  type GoogleBusinessSettings,
  GoogleBusinessTargetValues,
  parseGoogleBusinessDateTime,
  validateGoogleBusinessContent,
} from "@delulu/core/publishing/google-business";
import {
  getValidMediaUrls,
  type SocialPublishInputType,
} from "@delulu/core/publishing/post";
import { Effect, Schema } from "effect";
import {
  ambiguousPublish,
  type ConnectionError,
  invalidMedia,
  profileNotFound,
  publishRejected,
  rateLimited,
  tokenExpired,
} from "../../errors";
import { ConnectionStore } from "../../services/connection-store";
import { ensureFreshToken } from "../../services/token-service";
import type { PlatformPublisher, PostResult } from "../../types";
import { LOCAL_POSTS_API, MAX_IMAGES, PROVIDER } from "./constants";

const CREATE_TIMEOUT_MS = 30_000;
const MAX_PROVIDER_MESSAGE = 300;
const ACCOUNT_NAME = /^accounts\/[A-Za-z0-9_-]+$/;
const LOCATION_NAME = /^locations\/[A-Za-z0-9_-]+$/;
const FALLBACK_POST_URL = "https://business.google.com/";

const LocalPostResponse = Schema.Struct({
  name: Schema.String.check(
    Schema.isPattern(
      /^accounts\/[A-Za-z0-9_-]+\/locations\/[A-Za-z0-9_-]+\/localPosts\/[A-Za-z0-9_-]+$/
    )
  ),
  searchUrl: Schema.optional(Schema.String),
  state: Schema.optional(Schema.String),
});

type Segment = SocialPublishInputType["content"][number];

const schedule = (settings: GoogleBusinessSettings) => {
  const start = parseGoogleBusinessDateTime(settings.eventStart ?? "");
  const end = parseGoogleBusinessDateTime(settings.eventEnd ?? "");
  if (!(start && end)) {
    throw new Error("Validated event schedule is missing");
  }
  return {
    startDate: start.date,
    startTime: start.time,
    endDate: end.date,
    endTime: end.time,
  };
};

const present = (value: string | undefined) =>
  value?.trim() ? value.trim() : undefined;

/**
 * The provider `LocalPost` body for validated settings. Fields that belong to
 * another post type are never sent; offers carry their link in the offer
 * itself because the provider ignores buttons on offers.
 */
export const buildGoogleBusinessLocalPost = (
  settings: GoogleBusinessSettings,
  segment: Pick<Segment, "text" | "media">
): Record<string, unknown> => {
  const photos = getValidMediaUrls(segment.media).filter(
    (item) => item.mediaType === "IMAGE" && item.url
  );
  const summary = present(segment.text);
  const callToAction =
    settings.topicType !== "OFFER" && settings.callToActionType
      ? {
          actionType: settings.callToActionType,
          ...(settings.callToActionType === "CALL"
            ? {}
            : { url: settings.callToActionUrl }),
        }
      : undefined;
  const offer =
    settings.topicType === "OFFER"
      ? Object.fromEntries(
          Object.entries({
            couponCode: present(settings.offerCouponCode),
            redeemOnlineUrl: present(settings.offerRedeemUrl),
            termsConditions: present(settings.offerTerms),
          }).filter(([, value]) => value !== undefined)
        )
      : undefined;
  return {
    topicType: settings.topicType,
    ...(settings.languageCode ? { languageCode: settings.languageCode } : {}),
    ...(summary ? { summary } : {}),
    ...(callToAction ? { callToAction } : {}),
    ...(settings.topicType === "STANDARD"
      ? {}
      : {
          event: {
            title: present(settings.eventTitle),
            schedule: schedule(settings),
          },
        }),
    ...(offer ? { offer } : {}),
    ...(photos.length > 0
      ? {
          media: photos.map((photo) => ({
            mediaFormat: "PHOTO",
            sourceUrl: photo.url,
          })),
        }
      : {}),
  };
};

/**
 * Classify a failed create. Only responses that prove nothing was created are
 * definite; transport failures and provider outages are uncertain so the
 * pipeline never retries into a duplicate post.
 */
export const classifyGoogleBusinessCreateFailure = (
  status: number,
  providerMessage?: string
): ConnectionError => {
  const detail = providerMessage?.slice(0, MAX_PROVIDER_MESSAGE);
  if (status === 401) {
    return tokenExpired(PROVIDER, "Reconnect Google Business Profile");
  }
  if (status === 403) {
    return publishRejected(
      PROVIDER,
      detail ??
        "Access denied. Check the API project's Business Profile access and your role on this location"
    );
  }
  if (status === 404) {
    return profileNotFound(PROVIDER);
  }
  if (status === 429) {
    return rateLimited(PROVIDER, detail ?? "Business Profile quota exceeded");
  }
  if (status >= 400 && status < 500) {
    return publishRejected(PROVIDER, detail ?? `request rejected (${status})`);
  }
  return ambiguousPublish(PROVIDER);
};

const providerMessage = async (response: Response) => {
  try {
    const body = (await response.json()) as {
      error?: { message?: unknown };
    };
    return typeof body.error?.message === "string"
      ? body.error.message
      : undefined;
  } catch {
    return undefined;
  }
};

const settingsFor = (
  content: SocialPublishInputType,
  socialProviderId: string
): Effect.Effect<GoogleBusinessSettings, ConnectionError> => {
  const setting = content.providerSettings;
  return Schema.decodeUnknownEffect(GoogleBusinessTargetValues)(
    setting?.type === "GOOGLE_BUSINESS" &&
      setting.socialProviderId === socialProviderId
      ? setting.settings
      : undefined
  ).pipe(
    Effect.mapError(() =>
      publishRejected(PROVIDER, "Choose a valid post type and settings")
    )
  );
};

export const googleBusinessPublisher: PlatformPublisher = {
  id: "GOOGLE_BUSINESS",
  publish: (ctx) =>
    Effect.gen(function* () {
      const store = yield* ConnectionStore;
      const profile = yield* store.getSocialProviderWithDecryptedTokens(
        ctx.socialProviderId
      );
      const account = profile?.googleBusinessAccount;
      const location = profile?.profileId;
      if (
        !(
          account &&
          location &&
          ACCOUNT_NAME.test(account) &&
          LOCATION_NAME.test(location)
        )
      ) {
        return yield* profileNotFound(PROVIDER);
      }
      const settings = yield* settingsFor(ctx.content, ctx.socialProviderId);
      const errors = validateGoogleBusinessContent(
        settings,
        ctx.content.content
      );
      if (errors.length > 0) {
        return yield* publishRejected(PROVIDER, errors.join("; "));
      }
      const segment = ctx.content.content[0] as Segment;
      const media = getValidMediaUrls(segment.media);
      if (
        media.length > MAX_IMAGES ||
        media.some((item) => item.mediaType !== "IMAGE")
      ) {
        return yield* invalidMedia(PROVIDER, "publish at most one photo");
      }
      const body = buildGoogleBusinessLocalPost(settings, segment);
      const accessToken = yield* ensureFreshToken(ctx.socialProviderId);
      const response = yield* Effect.tryPromise({
        try: () =>
          fetch(`${LOCAL_POSTS_API}/${account}/${location}/localPosts`, {
            method: "POST",
            redirect: "error",
            headers: {
              Authorization: `Bearer ${accessToken}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(CREATE_TIMEOUT_MS),
          }),
        // The request may have reached the provider before the failure.
        catch: () => ambiguousPublish(PROVIDER),
      });
      if (!response.ok) {
        const message = yield* Effect.promise(() => providerMessage(response));
        return yield* classifyGoogleBusinessCreateFailure(
          response.status,
          message
        );
      }
      const created = yield* Effect.tryPromise({
        try: () => response.json() as Promise<unknown>,
        catch: () => ambiguousPublish(PROVIDER),
      }).pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(LocalPostResponse)),
        Effect.mapError(() => ambiguousPublish(PROVIDER))
      );
      if (created.state === "REJECTED") {
        return yield* publishRejected(
          PROVIDER,
          "the post was rejected by content review"
        );
      }
      return {
        platformPostId: created.name,
        platformPostUrl:
          created.searchUrl?.startsWith("https://") === true
            ? created.searchUrl
            : FALLBACK_POST_URL,
        platformId: location,
        postId: ctx.content.postId,
        postedAt: new Date(),
      } satisfies PostResult;
    }),
};
