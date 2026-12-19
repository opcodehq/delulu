import { isDestinationLink } from "@delulu/core/publishing/destination-link";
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
  PublishContinuation,
  profileNotFound,
  publishRejected,
  rateLimited,
  tokenExpired,
} from "../../errors";
import { recordPublication } from "../../post-receipt";
import { requirePublishAccess } from "../../publish-progress";
import { ConnectionStore } from "../../services/connection-store";
import { ensureFreshCredentials } from "../../services/token-service";
import type {
  PlatformPublisher,
  PostResult,
  PublishContext,
} from "../../types";
import {
  LocalPostName,
  MAX_STATUS_POLLS,
  type PendingPost,
  pendingPost,
} from "./checkpoint";
import { LOCAL_POSTS_API, PROVIDER } from "./constants";
import { googleBusinessRules } from "./rules";

const REQUEST_TIMEOUT_MS = 30_000;
const MAX_PROVIDER_MESSAGE = 300;
const ACCOUNT_NAME = /^accounts\/[A-Za-z0-9_-]+$/;
const LOCATION_NAME = /^locations\/[A-Za-z0-9_-]+$/;

const LocalPostResponse = Schema.Struct({
  name: LocalPostName,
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

const saveProgress = (ctx: PublishContext, state: Record<string, unknown>) => {
  const persist = ctx.persistProviderState;
  return persist
    ? Effect.tryPromise({
        try: () => persist(state),
        catch: () => ambiguousPublish(PROVIDER),
      })
    : Effect.fail(ambiguousPublish(PROVIDER));
};

const scheduleStatusCheck = Effect.fnUntraced(function* (
  ctx: PublishContext,
  name: string,
  polls: number
) {
  if (polls >= MAX_STATUS_POLLS) {
    return yield* ambiguousPublish(PROVIDER);
  }
  const target = ctx.content.providerSettings;
  if (target?.type !== "GOOGLE_BUSINESS") {
    return yield* ambiguousPublish(PROVIDER);
  }
  yield* saveProgress(ctx, {
    googleBusinessTarget: {
      postId: ctx.content.postId,
      connectionId: ctx.socialProviderId,
      topicType: target.settings.topicType,
    },
    googleBusinessPost: name,
    googleBusinessPolls: polls,
  });
  return yield* new PublishContinuation({
    provider: PROVIDER,
    code: "PUBLISH_CONTINUATION",
    message: "Check the processing Business Profile post",
    retryable: true,
    resumeAt: Date.now() + Math.min(30_000 * 2 ** polls, 300_000),
  });
});

const submitOrPollPost = Effect.fnUntraced(function* (
  ctx: PublishContext,
  parent: string,
  pending: typeof PendingPost.Type | undefined,
  accessToken: string,
  body: ReturnType<typeof buildGoogleBusinessLocalPost>
) {
  const resource = pending?.googleBusinessPost ?? parent;
  const response = yield* Effect.tryPromise({
    try: () =>
      fetch(`${LOCAL_POSTS_API}/${resource}`, {
        method: pending ? "GET" : "POST",
        redirect: "manual",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
        },
        body: pending ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      }),
    catch: () => ambiguousPublish(PROVIDER),
  }).pipe(Effect.result);
  const polls = pending ? pending.googleBusinessPolls + 1 : 0;
  if (response._tag === "Failure") {
    return pending
      ? yield* scheduleStatusCheck(ctx, resource, polls)
      : yield* response.failure;
  }
  const result = response.success;
  if (!result.ok) {
    const message = yield* Effect.promise(() => providerMessage(result));
    if (pending) {
      // A failed read says nothing about whether the earlier create succeeded.
      return result.status === 429 || result.status >= 500
        ? yield* scheduleStatusCheck(ctx, resource, polls)
        : yield* ambiguousPublish(PROVIDER);
    }
    return yield* classifyGoogleBusinessCreateFailure(result.status, message);
  }
  const created = yield* Effect.tryPromise({
    try: () => result.json() as Promise<unknown>,
    catch: () => ambiguousPublish(PROVIDER),
  }).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(LocalPostResponse)),
    Effect.mapError(() => ambiguousPublish(PROVIDER))
  );
  if (
    !created.name.startsWith(`${parent}/`) ||
    (pending && created.name !== resource)
  ) {
    return yield* ambiguousPublish(PROVIDER);
  }
  if (created.state === "PROCESSING") {
    return yield* scheduleStatusCheck(ctx, created.name, polls);
  }
  return created;
});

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
          profile?._id === ctx.socialProviderId &&
          profile.socialType === "GOOGLE_BUSINESS" &&
          ctx.content.socialProviderId === ctx.socialProviderId &&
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
      const parent = account + "/" + location + "/localPosts";
      const state = ctx.providerState;
      const pending = pendingPost(state, {
        postId: ctx.content.postId,
        connectionId: ctx.socialProviderId,
        profileId: location,
        googleBusinessAccount: account,
        topicType: settings.topicType,
        segmentCount: ctx.content.content.length,
      });
      if (state && Object.keys(state).length && !pending) {
        return yield* ambiguousPublish(PROVIDER);
      }
      if (!pending) {
        const validation = googleBusinessRules.validate(segment);
        if (!validation.valid) {
          return yield* invalidMedia(PROVIDER, validation.errors.join(". "));
        }
        if (
          segment.media.some(
            ({ url }) => !(url?.trim() && isDestinationLink(url))
          )
        ) {
          return yield* invalidMedia(
            PROVIDER,
            "A photo needs an HTTP or HTTPS URL without credentials"
          );
        }
      }
      const { accessToken } = yield* ensureFreshCredentials(
        ctx.socialProviderId,
        profile
      );
      if (!pending) {
        yield* requirePublishAccess(ctx, PROVIDER, location);
      }
      const created = yield* submitOrPollPost(
        ctx,
        parent,
        pending,
        accessToken,
        buildGoogleBusinessLocalPost(settings, segment)
      );
      if (created.state === "REJECTED") {
        if (pending) {
          yield* saveProgress(ctx, {});
        }
        return yield* publishRejected(
          PROVIDER,
          "the post was rejected by content review"
        );
      }
      if (created.state !== "LIVE") {
        return yield* ambiguousPublish(PROVIDER);
      }
      return {
        ...(yield* recordPublication(ctx, {
          platform: "GOOGLE_BUSINESS",
          remoteId: created.name,
          searchUrl: created.searchUrl ?? "",
          profileId: location,
          postId: ctx.content.postId,
          connectionId: ctx.socialProviderId,
          topicType: settings.topicType,
        })),
        platformId: location,
        postId: ctx.content.postId,
        postedAt: new Date(),
      } satisfies PostResult;
    }),
};
