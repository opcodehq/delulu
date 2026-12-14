import {
  getValidMediaUrls,
  promotionContentTypes,
  type TikTokSettings,
} from "@delulu/core/publishing/post";
import {
  tikTokAudienceIssue,
  tikTokPhotoTitleIssue,
} from "@delulu/core/publishing/tiktok";
import axios from "axios";
import { Duration, Effect } from "effect";
import {
  ambiguousPublish,
  apiError,
  type ConnectionError,
  fromUnknownCreate,
  fromUnknownHttp,
  invalidMedia,
  mediaProcessingError,
  mediaProcessingTimeout,
  profileNotFound,
  publishRejected,
  tokenExpired,
} from "../../errors";
import { requirePublishAccess } from "../../publish-progress";
import {
  ConnectionStore,
  type SocialProviderTokens,
} from "../../services/connection-store";
import { ensureFreshCredentials } from "../../services/token-service";
import type {
  PlatformPublisher,
  PostResult,
  PublishContext,
} from "../../types";
import {
  isTikTokPostId,
  isTikTokPublishId,
  tikTokCheckpoint,
  tikTokHandoffInstructions,
  tikTokPublication,
  tikTokTarget,
} from "./checkpoint";
import {
  PHOTO_INIT_URL,
  POLL_INTERVAL_MS,
  POLL_MAX_ATTEMPTS,
  PROVIDER,
  STATUS_FETCH_URL,
  VIDEO_INIT_URL,
} from "./constants";
import { getTikTokCreatorInfo } from "./queries";
import { tiktokRules } from "./rules";

export const buildTikTokCommercialFields = (
  promotionContent: TikTokSettings["promotionContent"]
) => ({
  brand_organic_toggle:
    promotionContent === promotionContentTypes.SELF ||
    promotionContent === promotionContentTypes.BOTH,
  brand_content_toggle:
    promotionContent === promotionContentTypes.PAID ||
    promotionContent === promotionContentTypes.BOTH,
});

const aigcField = (settings: TikTokSettings) =>
  settings.isAigc ? { is_aigc: true } : {};

/** Direct Post video request. An empty caption is omitted, never invented. */
export const buildTikTokVideoPost = (
  videoUrl: string,
  caption: string,
  media: { thumbnailTimestamp?: number },
  settings: TikTokSettings
) => ({
  source_info: { source: "PULL_FROM_URL" as const, video_url: videoUrl },
  post_info: {
    ...(caption ? { title: caption } : {}),
    privacy_level: settings.privacy,
    disable_duet: settings.allowDuet === false,
    disable_comment: settings.allowComments === false,
    disable_stitch: settings.allowStitch === false,
    // TikTok uses the first frame when the cover timestamp is omitted.
    ...(media.thumbnailTimestamp === undefined
      ? {}
      : {
          video_cover_timestamp_ms: Math.max(
            0,
            Math.floor(media.thumbnailTimestamp * 1000)
          ),
        }),
    ...buildTikTokCommercialFields(settings.promotionContent),
    ...aigcField(settings),
  },
});

/**
 * Direct Post photo request. The authored title and caption map to TikTok's
 * separate `title` and `description`; `is_aigc` is a top-level photo field.
 */
export const buildTikTokPhotoPost = (
  photoUrls: string[],
  content: { title?: string; caption: string },
  settings: TikTokSettings
) => ({
  media_type: "PHOTO" as const,
  post_mode: "DIRECT_POST" as const,
  post_info: {
    ...(content.title ? { title: content.title } : {}),
    ...(content.caption ? { description: content.caption } : {}),
    privacy_level: settings.privacy,
    disable_comment: settings.allowComments === false,
    auto_add_music: true,
    ...buildTikTokCommercialFields(settings.promotionContent),
  },
  source_info: {
    source: "PULL_FROM_URL" as const,
    photo_images: photoUrls,
    photo_cover_index: 0,
  },
  ...aigcField(settings),
});

/** Init error codes that prove TikTok created nothing for the request. */
const definiteInitRejections = new Set([
  "invalid_param",
  "spam_risk_too_many_posts",
  "spam_risk_user_banned_from_posting",
  "spam_risk_too_many_pending_share",
  "reached_active_user_cap",
  "unaudited_client_can_only_post_to_private_accounts",
  "url_ownership_unverified",
  "privacy_level_option_mismatch",
  "app_version_check_failed",
]);

/** Classify a failed init request; unknown failures stay ambiguous. */
export const classifyTikTokInitError = (error: unknown): ConnectionError => {
  const response = (
    error as {
      response?: {
        status?: number;
        data?: { error?: { code?: string; message?: string } };
      };
    }
  )?.response;
  const code = response?.data?.error?.code;
  const detail = response?.data?.error?.message || code;
  if (code === "access_token_invalid" || code === "scope_not_authorized") {
    return tokenExpired(PROVIDER, detail);
  }
  if (code && definiteInitRejections.has(code)) {
    return publishRejected(PROVIDER, detail ?? code);
  }
  return fromUnknownCreate(PROVIDER, error);
};

const mediaFailReasons = new Set([
  "file_format_check_failed",
  "duration_check_failed",
  "frame_rate_check_failed",
  "picture_size_check_failed",
  "video_pull_failed",
  "photo_pull_failed",
]);

/**
 * A FAILED status means the whole publish failed and nothing was posted, so
 * each reason is definite except TikTok's temporary `internal` failure.
 */
export const classifyTikTokFailReason = (
  reason: string | undefined
): ConnectionError => {
  const detail = reason || "Unknown error";
  if (reason === "internal") {
    return apiError(PROVIDER, 503, "TikTok processing temporarily failed");
  }
  if (reason === "auth_removed") {
    return tokenExpired(PROVIDER, "The creator revoked access to TikTok");
  }
  if (reason && mediaFailReasons.has(reason)) {
    return invalidMedia(PROVIDER, detail);
  }
  return publishRejected(PROVIDER, detail);
};

/**
 * TikTok publishing (Effect port of `worker/providers/tiktok.provider.ts`).
 *
 * Flow: refresh the access token (TikTok's short-lived tokens expire fast),
 * init a video publish via PULL_FROM_URL, poll publish status until
 * PUBLISH_COMPLETE, then use the public post ID returned after moderation when
 * TikTok makes one available.
 */

interface TikTokResponse {
  error?: { code?: string };
}
const hasProviderError = (response: TikTokResponse) =>
  response.error !== undefined && response.error?.code !== "ok";

interface TikTokVideoInitResponse extends TikTokResponse {
  data?: { publish_id?: string };
}
interface TikTokStatusResponse extends TikTokResponse {
  data?: {
    status?: string;
    fail_reason?: string;
    publicaly_available_post_id?: unknown;
  };
}
const getProfile = (
  socialProviderId: string
): Effect.Effect<SocialProviderTokens, ConnectionError, ConnectionStore> =>
  Effect.gen(function* () {
    const store = yield* ConnectionStore;
    const profile =
      yield* store.getSocialProviderWithDecryptedTokens(socialProviderId);
    if (
      !profile?.accessToken ||
      profile._id !== socialProviderId ||
      profile.socialType !== "TIKTOK"
    ) {
      return yield* Effect.fail(profileNotFound(PROVIDER));
    }
    return profile;
  });

/** Send one init request; only TikTok's returned publish_id is progress. */
const initPublish = (
  accessToken: string,
  url: string,
  body: unknown
): Effect.Effect<string, ConnectionError> =>
  Effect.gen(function* () {
    const data = yield* Effect.tryPromise({
      try: () =>
        axios
          .post(url, body, {
            headers: {
              Authorization: `Bearer ${accessToken}`,
              "Content-Type": "application/json; charset=UTF-8",
            },
          })
          .then((response) => response.data as TikTokVideoInitResponse),
      catch: classifyTikTokInitError,
    });
    const publishId = data?.data?.publish_id;
    if (!isTikTokPublishId(publishId) || hasProviderError(data)) {
      // The request was accepted but the receipt is unusable.
      return yield* Effect.fail(ambiguousPublish(PROVIDER));
    }
    return publishId;
  });

// A numeric record ID can exceed Number.MAX_SAFE_INTEGER. Keep the original
// token before Axios turns it into a rounded number. Older runtimes without
// reviver source support can still accept strings and safe integers.
function decodeStatus(body: unknown) {
  if (typeof body !== "string") {
    return body;
  }
  try {
    return JSON.parse(
      body,
      function preserveRecordId(
        this: unknown,
        _key: string,
        value: unknown,
        context?: { source?: string }
      ) {
        return Array.isArray(this) && typeof value === "number"
          ? (context?.source ?? value)
          : value;
      }
    );
  } catch {
    // Preserve the HTTP status for non-JSON errors such as gateway failures.
    return body;
  }
}

const checkPostStatus = (
  accessToken: string,
  publishId: string
): Effect.Effect<
  { status: string; fail_reason?: string; postId?: string },
  ConnectionError
> =>
  Effect.gen(function* () {
    const data = yield* Effect.tryPromise({
      try: () =>
        axios
          .post(
            STATUS_FETCH_URL,
            { publish_id: publishId },
            {
              transformResponse: decodeStatus,
              headers: {
                Authorization: `Bearer ${accessToken}`,
                "Content-Type": "application/json; charset=UTF-8",
              },
            }
          )
          .then((r) => r.data as TikTokStatusResponse),
      catch: (err) => fromUnknownHttp(PROVIDER, err),
    });

    if (!data?.data) {
      return yield* Effect.fail(
        mediaProcessingError(PROVIDER, "Failed to get post status from TikTok")
      );
    }
    const {
      status,
      fail_reason: reason,
      publicaly_available_post_id: ids,
    } = data.data;
    const first: unknown = Array.isArray(ids) ? ids[0] : undefined;
    const postId = Number.isSafeInteger(first) ? String(first) : first;
    if (
      hasProviderError(data) ||
      typeof status !== "string" ||
      !status ||
      (reason != null &&
        (typeof reason !== "string" ||
          (reason !== "" && status !== "FAILED"))) ||
      (ids != null && (!Array.isArray(ids) || ids.length > 1)) ||
      (postId !== undefined &&
        (status !== "PUBLISH_COMPLETE" || !isTikTokPostId(postId)))
    ) {
      return yield* ambiguousPublish(PROVIDER);
    }
    return {
      status,
      fail_reason: reason,
      postId,
    };
  });

type PollResult =
  | { readonly status: "PUBLISH_COMPLETE"; readonly postId?: string }
  | { readonly status: "FAILED"; readonly reason?: string }
  | { readonly status: "SEND_TO_USER_INBOX" };

/**
 * Poll publish status until a terminal state. With `untilPublicId`, keep
 * polling after PUBLISH_COMPLETE until moderation exposes the public post ID.
 */
const pollPublish = (
  accessToken: string,
  publishId: string,
  untilPublicId: boolean,
  attempt = 0
): Effect.Effect<PollResult, ConnectionError> =>
  Effect.gen(function* () {
    if (attempt >= POLL_MAX_ATTEMPTS) {
      return yield* Effect.fail(mediaProcessingTimeout(PROVIDER));
    }
    const { status, fail_reason, postId } = yield* checkPostStatus(
      accessToken,
      publishId
    );
    if (status === "FAILED") {
      return { status, reason: fail_reason };
    }
    if (status === "SEND_TO_USER_INBOX") {
      return { status };
    }
    if (status === "PUBLISH_COMPLETE" && (postId || !untilPublicId)) {
      return { status, postId };
    }
    yield* Effect.sleep(Duration.millis(POLL_INTERVAL_MS));
    return yield* pollPublish(
      accessToken,
      publishId,
      untilPublicId,
      attempt + 1
    );
  });

const publishContent = (
  ctx: PublishContext,
  profile: SocialProviderTokens
): Effect.Effect<PostResult, ConnectionError, ConnectionStore> =>
  Effect.gen(function* () {
    const { content, providerState, persistProviderState } = ctx;
    const firstContent = content.content[0];
    if (!firstContent) {
      return yield* Effect.fail(
        invalidMedia(PROVIDER, "No content to publish")
      );
    }

    const tiktokSettings =
      content.providerSettings?.type === "TIKTOK"
        ? content.providerSettings.settings
        : undefined;
    if (!tiktokSettings) {
      return yield* Effect.fail(
        invalidMedia(PROVIDER, "TikTok creator settings are required")
      );
    }

    const target = tikTokTarget.safeParse({
      postId: content.postId,
      connectionId: profile._id,
      profileId: profile.profileId,
      privacy: tiktokSettings.privacy,
    }).data;
    if (
      !target ||
      content.socialProviderId !== target.connectionId ||
      content.providerSettings?.socialProviderId !== target.connectionId
    ) {
      return yield* ambiguousPublish(PROVIDER);
    }
    const checkpoint = providerState && tikTokCheckpoint(providerState, target);
    if (!checkpoint && providerState && Object.keys(providerState).length > 0) {
      return yield* ambiguousPublish(PROVIDER);
    }
    if (checkpoint?.tiktokStatus === "SEND_TO_USER_INBOX") {
      return yield* sentToInbox();
    }
    // Only a confirmed rejection permits a fresh create on a retry.
    const storedPublishId =
      checkpoint?.tiktokStatus === "FAILED"
        ? undefined
        : checkpoint?.tiktokPublishId;
    const storedPostId =
      checkpoint?.tiktokStatus === "PUBLISH_COMPLETE"
        ? checkpoint.tiktokPublicPostId
        : undefined;
    if (
      checkpoint?.tiktokStatus === "PUBLISH_COMPLETE" &&
      (storedPostId !== undefined || tiktokSettings.privacy === "SELF_ONLY")
    ) {
      return {
        ...tikTokPublication(
          checkpoint.tiktokPublishId,
          storedPostId,
          profile.username
        ),
        postId: content.postId,
        platformId: profile._id,
        postedAt: new Date(),
      } satisfies PostResult;
    }
    const caption = firstContent.text ?? "";
    const photoTitle = firstContent.title?.trim() ?? "";
    if (!storedPublishId) {
      if (content.content.length !== 1) {
        return yield* Effect.fail(
          invalidMedia(PROVIDER, "Expected one TikTok post")
        );
      }
      const validation = tiktokRules.validate({
        text: caption,
        media: firstContent.media,
      });
      if (!validation.valid) {
        return yield* Effect.fail(
          invalidMedia(PROVIDER, validation.errors.join(". "))
        );
      }
      const issue =
        tikTokAudienceIssue(tiktokSettings) ??
        (firstContent.media[0]?.mediaType === "IMAGE"
          ? tikTokPhotoTitleIssue(photoTitle)
          : undefined);
      if (issue) {
        return yield* Effect.fail(publishRejected(PROVIDER, issue));
      }
    }
    const validMedia = getValidMediaUrls(firstContent.media);
    const videoMedia = validMedia.find((m) => m.mediaType === "VIDEO" && m.url);
    const photoUrls = validMedia.flatMap((item) =>
      item.mediaType === "IMAGE" && item.url ? [item.url] : []
    );
    const { accessToken: freshAccessToken } = yield* ensureFreshCredentials(
      profile._id,
      profile
    );
    if (!storedPublishId) {
      const creator = yield* getTikTokCreatorInfo({
        accessToken: freshAccessToken,
      });
      if (!creator.privacy_level_options.includes(tiktokSettings.privacy)) {
        return yield* Effect.fail(
          publishRejected(
            PROVIDER,
            "The selected privacy level is not available for this creator"
          )
        );
      }
      if (creator.comment_disabled && tiktokSettings.allowComments) {
        return yield* Effect.fail(
          publishRejected(PROVIDER, "Comments are disabled for this creator")
        );
      }
      if (creator.duet_disabled && tiktokSettings.allowDuet) {
        return yield* Effect.fail(
          publishRejected(PROVIDER, "Duet is disabled for this creator")
        );
      }
      if (creator.stitch_disabled && tiktokSettings.allowStitch) {
        return yield* Effect.fail(
          publishRejected(PROVIDER, "Stitch is disabled for this creator")
        );
      }
      if (
        videoMedia?.durationSeconds !== undefined &&
        videoMedia.durationSeconds > creator.max_video_post_duration_sec
      ) {
        return yield* Effect.fail(
          invalidMedia(
            PROVIDER,
            `Video duration exceeds this creator's ${creator.max_video_post_duration_sec}-second limit`
          )
        );
      }
    }

    if (!persistProviderState) {
      return yield* Effect.fail(
        publishRejected(PROVIDER, "Durable publish progress is unavailable")
      );
    }

    const save = (state: Record<string, unknown>) =>
      Effect.tryPromise({
        try: () => persistProviderState({ ...state, tiktokTarget: target }),
        catch: () => ambiguousPublish(PROVIDER),
      });
    let publishId: string;
    if (storedPublishId) {
      publishId = storedPublishId;
    } else {
      yield* requirePublishAccess(ctx, PROVIDER, target.profileId);
      publishId = videoMedia?.url
        ? yield* initPublish(
            freshAccessToken,
            VIDEO_INIT_URL,
            buildTikTokVideoPost(
              videoMedia.url,
              caption,
              videoMedia,
              tiktokSettings
            )
          )
        : yield* initPublish(
            freshAccessToken,
            PHOTO_INIT_URL,
            buildTikTokPhotoPost(
              photoUrls,
              { title: photoTitle, caption },
              tiktokSettings
            )
          );
      yield* save({
        tiktokStatus: "INITIATED",
        tiktokPublishId: publishId,
      });
    }

    // Terminal non-published states are checkpointed before failing so a
    // retry neither re-polls a dead publish nor reports an inbox draft as live.
    const settle = (result: PollResult) =>
      Effect.gen(function* () {
        if (result.status === "FAILED") {
          yield* save({
            tiktokStatus: "FAILED",
            tiktokPublishId: publishId,
            ...(result.reason ? { tiktokFailReason: result.reason } : {}),
          });
          return yield* Effect.fail(classifyTikTokFailReason(result.reason));
        }
        if (result.status === "SEND_TO_USER_INBOX") {
          yield* save({
            tiktokStatus: "SEND_TO_USER_INBOX",
            tiktokPublishId: publishId,
          });
          return yield* Effect.fail(sentToInbox());
        }
        return result.postId ?? null;
      });

    let publicPostId = typeof storedPostId === "string" ? storedPostId : null;
    if (checkpoint?.tiktokStatus !== "PUBLISH_COMPLETE") {
      publicPostId = yield* settle(
        yield* pollPublish(freshAccessToken, publishId, false)
      );
      yield* save({
        tiktokStatus: "PUBLISH_COMPLETE",
        tiktokPublishId: publishId,
        ...(publicPostId ? { tiktokPublicPostId: publicPostId } : {}),
      });
    }
    if (!publicPostId && tiktokSettings.privacy !== "SELF_ONLY") {
      const result = yield* pollPublish(freshAccessToken, publishId, true);
      if (!(result.status === "PUBLISH_COMPLETE" && result.postId)) {
        // Never downgrade a confirmed PUBLISH_COMPLETE checkpoint.
        return yield* Effect.fail(
          mediaProcessingError(
            PROVIDER,
            `TikTok reported ${result.status} after the post was published`
          )
        );
      }
      publicPostId = result.postId;
      yield* save({
        tiktokStatus: "PUBLISH_COMPLETE",
        tiktokPublishId: publishId,
        tiktokPublicPostId: publicPostId,
      });
    }

    return {
      ...tikTokPublication(publishId, publicPostId, profile.username),
      postId: content.postId,
      platformId: profile._id,
      postedAt: new Date(),
    } satisfies PostResult;
  });

/**
 * Inbox delivery is not a publication. The content exists in the creator's
 * TikTok inbox, so this is neither published nor safe to send again.
 */
const sentToInbox = () =>
  mediaProcessingError(PROVIDER, tikTokHandoffInstructions);

export const tiktokPublisher: PlatformPublisher = {
  id: "TIKTOK",
  publish: (ctx: PublishContext) =>
    getProfile(ctx.socialProviderId).pipe(
      Effect.flatMap((profile) => publishContent(ctx, profile))
    ),
};
