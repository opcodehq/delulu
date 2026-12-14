import {
  facebookLinkIssue,
  facebookPageAudienceIssue,
  facebookStoryIssue,
} from "@delulu/core/publishing/facebook";
import type { MediaType } from "@delulu/core/publishing/post";
import axios from "axios";
import { Duration, Effect } from "effect";
import {
  ambiguousPublish,
  type ConnectionError,
  fromUnknownCreate,
  fromUnknownHttp,
  invalidMedia,
  mediaProcessingError,
  PublishContinuation,
  profileNotFound,
} from "../../errors";
import { recordPublication } from "../../post-receipt";
import {
  requirePublishAccess,
  savePublishProgress,
} from "../../publish-progress";
import { ConnectionStore } from "../../services/connection-store";
import type {
  PlatformPublisher,
  PostResult,
  PublishContext,
} from "../../types";
import { pagePostId, reelCheckpoint } from "./checkpoint";
import { POLL_INTERVAL_MS, POLL_MAX_ATTEMPTS, PROVIDER } from "./constants";
import { facebookPermalink } from "./permalink";
import { facebookRules } from "./rules";
import { publishStory } from "./story";
import {
  type FacebookProfile,
  graph,
  graphOptions,
  initializeVideoUpload,
  uploadPhoto,
  uploadVideoContent,
} from "./upload";

interface FacebookVideoStatus {
  video_status: string;
  publishing_phase?: { status?: string; publish_status?: string };
  processing_phase?: {
    status: string;
    errors?: { message: string; code: number }[];
  };
}
interface FacebookPostResponse {
  id: string;
  post_id?: string;
}
interface FacebookPostDetails {
  id: string;
  permalink_url: string;
}

// ── Profile ─────────────────────────────────────────────────────────────────

const getProfile = (
  socialProviderId: string
): Effect.Effect<FacebookProfile, ConnectionError, ConnectionStore> =>
  Effect.gen(function* () {
    const store = yield* ConnectionStore;
    const profile =
      yield* store.getSocialProviderWithDecryptedTokens(socialProviderId);
    if (
      !(
        profile?.accessToken &&
        profile.profileId &&
        profile._id === socialProviderId &&
        profile.socialType === "FACEBOOK"
      )
    ) {
      return yield* Effect.fail(profileNotFound(PROVIDER));
    }
    return {
      id: profile._id,
      profileId: profile.profileId,
      accessToken: profile.accessToken,
      username: profile.username ?? "",
    };
  });

const publishReel = (
  profile: FacebookProfile,
  videoId: string,
  description: string
): Effect.Effect<string, ConnectionError> =>
  Effect.gen(function* () {
    const data = yield* Effect.tryPromise({
      try: () =>
        axios
          .post(
            graph(`${profile.profileId}/video_reels`),
            {
              video_id: videoId,
              upload_phase: "finish",
              description,
              video_state: "PUBLISHED",
            },
            graphOptions(profile)
          )
          .then((r) => r.data as { success?: boolean }),
      catch: (e) => fromUnknownCreate(PROVIDER, e),
    });
    if (typeof data?.success !== "boolean") {
      return yield* Effect.fail(ambiguousPublish(PROVIDER));
    }
    if (!data.success) {
      return yield* Effect.fail(
        mediaProcessingError(PROVIDER, "Reel publish failed")
      );
    }
    // Always return the videoId — we still wait for processing to complete.
    return videoId;
  });

const checkVideoStatus = (
  videoId: string,
  profile: FacebookProfile
): Effect.Effect<FacebookVideoStatus | undefined, ConnectionError> =>
  Effect.tryPromise({
    try: () =>
      axios
        .get(graph(videoId), {
          ...graphOptions(profile),
          params: {
            fields: "status,id,title,description,updated_time",
          },
        })
        .then((r) =>
          r.data?.id === videoId
            ? (r.data.status as FacebookVideoStatus)
            : undefined
        ),
    catch: (e) => fromUnknownHttp(PROVIDER, e),
  });

const checkPublication = (
  videoId: string,
  profile: FacebookProfile
): Effect.Effect<boolean, ConnectionError> =>
  Effect.gen(function* () {
    const status = yield* checkVideoStatus(videoId, profile);

    const publication = status?.publishing_phase;
    if (!status?.video_status) {
      return yield* Effect.fail(ambiguousPublish(PROVIDER));
    }
    if (
      status.video_status === "error" ||
      status.video_status === "expired" ||
      status.processing_phase?.status === "error" ||
      publication?.status === "error" ||
      publication?.publish_status === "error"
    ) {
      return yield* Effect.fail(
        mediaProcessingError(PROVIDER, "Reel processing or publication failed")
      );
    }
    if (publication?.publish_status === "published") {
      return true;
    }
    if (
      publication?.publish_status === "draft" ||
      publication?.publish_status === "scheduled"
    ) {
      return yield* Effect.fail(ambiguousPublish(PROVIDER));
    }

    return false;
  });

const processReelMedia = (
  media: MediaType,
  profile: FacebookProfile,
  text: string,
  ctx: PublishContext
): Effect.Effect<string, ConnectionError> =>
  Effect.gen(function* () {
    const { providerState: state = {}, persistProviderState: persist } = ctx;
    const saved = reelCheckpoint(state);
    const save = (videoId: string, polls: number) =>
      savePublishProgress(
        PROVIDER,
        persist,
        {
          facebookPageId: profile.profileId,
          facebookReelId: videoId,
          facebookPolls: polls,
        },
        polls === 0 ? profile.profileId : undefined
      );

    const defer = (videoId: string, polls: number) =>
      Effect.gen(function* () {
        if (polls >= POLL_MAX_ATTEMPTS) {
          return yield* Effect.fail(ambiguousPublish(PROVIDER));
        }
        yield* save(videoId, polls);
        return yield* Effect.fail(
          new PublishContinuation({
            code: "PUBLISH_CONTINUATION",
            provider: PROVIDER,
            retryable: true,
            message: "Check Facebook Reel publication",
            resumeAt: Date.now() + POLL_INTERVAL_MS,
          })
        );
      });

    let id = saved?.videoId;
    if (!id) {
      if (!media.url) {
        return yield* Effect.fail(
          invalidMedia(PROVIDER, "Video URL is required")
        );
      }
      const { videoId, uploadUrl } = yield* initializeVideoUpload(
        profile,
        "video_reels"
      );
      if (
        persist &&
        !reelCheckpoint({
          facebookReelId: videoId,
          facebookPageId: profile.profileId,
          facebookPolls: 0,
        })
      ) {
        return yield* Effect.fail(
          mediaProcessingError(PROVIDER, "Invalid Reel ID")
        );
      }
      yield* uploadVideoContent(uploadUrl, media.url, profile.accessToken);
      // Once finish might have reached Graph, every restart must be read-only.
      yield* save(videoId, 0);
      yield* publishReel(profile, videoId, text).pipe(
        Effect.catch((error) =>
          persist && (error.retryable || error.code === "AMBIGUOUS_PUBLISH")
            ? defer(videoId, 1)
            : Effect.fail(error)
        )
      );
      id = videoId;
    }
    const videoId = id;
    for (let polls = saved?.polls ?? 0; polls < POLL_MAX_ATTEMPTS; polls++) {
      const published = yield* checkPublication(videoId, profile).pipe(
        Effect.catch((error): Effect.Effect<never, ConnectionError> => {
          if (error.code === "MEDIA_PROCESSING_FAILED") {
            return Effect.fail(error);
          }
          if (persist && error.retryable) {
            return defer(videoId, polls + 1);
          }
          return Effect.fail(ambiguousPublish(PROVIDER));
        })
      );
      if (published) {
        return videoId;
      }
      if (persist) {
        return yield* defer(videoId, polls + 1);
      }
      yield* Effect.sleep(Duration.millis(POLL_INTERVAL_MS));
    }
    return yield* Effect.fail(ambiguousPublish(PROVIDER));
  });

// ── Feed post ────────────────────────────────────────────────────────────────

const createFeedPost = (
  profile: FacebookProfile,
  message: string,
  mediaIds: string[],
  destinationLink?: string
): Effect.Effect<FacebookPostResponse, ConnectionError> => {
  const options = graphOptions(profile);
  const data: Record<string, string | { media_fbid: string }[]> = {
    message,
    published: "1",
    ...(destinationLink ? { link: destinationLink } : {}),
  };
  if (mediaIds.length > 0) {
    data.attached_media = mediaIds.map((id) => ({ media_fbid: id }));
  }
  return Effect.tryPromise({
    try: () =>
      axios
        .post<FacebookPostResponse>(graph(`${profile.profileId}/feed`), data, {
          ...options,
          headers: {
            ...options.headers,
            "Content-Type": "application/x-www-form-urlencoded",
          },
        })
        .then((r) => r.data),
    catch: (e) => fromUnknownCreate(PROVIDER, e),
  });
};

const getPostDetails = (
  postId: string,
  profile: FacebookProfile
): Effect.Effect<FacebookPostDetails, ConnectionError> =>
  Effect.tryPromise({
    try: () =>
      axios
        .get<FacebookPostDetails>(graph(postId), {
          ...graphOptions(profile),
          params: { fields: "id,permalink_url" },
        })
        .then((r) => r.data),
    catch: (e) => fromUnknownHttp(PROVIDER, e),
  });

// ── Orchestration ────────────────────────────────────────────────────────────

const publishContent = (
  ctx: PublishContext,
  profile: FacebookProfile
): Effect.Effect<PostResult, ConnectionError> =>
  Effect.gen(function* () {
    const { content } = ctx;
    const firstContent = content.content[0];
    if (
      content.socialProviderId !== profile.id ||
      (content.providerSettings &&
        (content.providerSettings.type !== "FACEBOOK" ||
          content.providerSettings.socialProviderId !== profile.id))
    ) {
      return yield* profileNotFound(PROVIDER);
    }
    if (!firstContent || content.content.length !== 1) {
      return yield* Effect.fail(
        invalidMedia(PROVIDER, "Expected one Facebook post")
      );
    }

    const destinationLink =
      content.providerSettings?.type === "FACEBOOK"
        ? content.providerSettings.settings.destinationLink
        : undefined;
    const linkIssue = facebookLinkIssue(destinationLink, content.content);
    if (linkIssue) {
      return yield* Effect.fail(invalidMedia(PROVIDER, linkIssue));
    }
    if (content.providerSettings?.type === "FACEBOOK") {
      const issue = facebookPageAudienceIssue(
        content.providerSettings.settings.privacy
      );
      if (issue) {
        return yield* Effect.fail(invalidMedia(PROVIDER, issue));
      }
    }
    const validation = facebookRules.validate(firstContent);
    if (!validation.valid) {
      return yield* Effect.fail(
        invalidMedia(PROVIDER, validation.errors.join(". "))
      );
    }
    if (
      content.providerSettings?.type === "FACEBOOK" &&
      content.providerSettings.settings.shareToStory
    ) {
      const issue = facebookStoryIssue(
        content.providerSettings.settings,
        content.content
      );
      if (issue) {
        return yield* Effect.fail(invalidMedia(PROVIDER, issue));
      }
      const receipt = yield* publishStory(profile, firstContent.media[0], ctx);
      return {
        ...receipt,
        platformId: profile.id,
        postId: content.postId,
        postedAt: new Date(),
      };
    }
    const validMedia = firstContent.media;
    const video = validMedia.find((media) => media.mediaType === "VIDEO");
    const state = ctx.providerState ?? {};
    if (
      Object.keys(state).length &&
      (!video || reelCheckpoint(state)?.pageId !== profile.profileId)
    ) {
      return yield* Effect.fail(ambiguousPublish(PROVIDER));
    }
    if (video) {
      const videoId = yield* processReelMedia(
        video,
        profile,
        firstContent.text,
        ctx
      );
      return {
        ...(yield* recordPublication(ctx, {
          platform: "FACEBOOK",
          kind: "reel",
          postId: content.postId,
          profileId: profile.profileId,
          connectionId: profile.id,
          remoteId: videoId,
        })),
        postId: content.postId,
        platformId: profile.id,
        postedAt: new Date(),
      } satisfies PostResult;
    }

    // Otherwise create a feed post for photos/text.
    const mediaIds = new Set<string>();
    const batchSize = 4;
    for (let offset = 0; offset < validMedia.length; offset += batchSize) {
      yield* requirePublishAccess(ctx, PROVIDER, profile.profileId);
      const uploaded = yield* Effect.forEach(
        validMedia.slice(offset, offset + batchSize),
        (media) => uploadPhoto(media, profile),
        { concurrency: batchSize }
      );
      for (const id of uploaded) {
        if (mediaIds.has(id)) {
          return yield* mediaProcessingError(
            PROVIDER,
            "Duplicate Page photo ID"
          );
        }
        mediaIds.add(id);
      }
    }
    yield* savePublishProgress(
      PROVIDER,
      ctx.persistProviderState,
      {
        stage: "facebook_feed_publishing",
        postId: content.postId,
        connectionId: profile.id,
        profileId: profile.profileId,
      },
      profile.profileId
    );
    const postResponse = yield* createFeedPost(
      profile,
      firstContent.text,
      [...mediaIds],
      destinationLink
    );
    if (!pagePostId(profile.profileId, postResponse?.id)) {
      return yield* ambiguousPublish(PROVIDER);
    }
    const link = getPostDetails(postResponse.id, profile).pipe(
      Effect.map((details) =>
        details?.id === postResponse.id
          ? (facebookPermalink(details.permalink_url, "post") ?? "")
          : ""
      ),
      Effect.orElseSucceed(() => "")
    );
    return {
      ...(yield* recordPublication(
        ctx,
        {
          platform: "FACEBOOK",
          kind: "feed",
          postId: content.postId,
          profileId: profile.profileId,
          connectionId: profile.id,
          remoteId: postResponse.id,
        },
        link
      )),
      postId: content.postId,
      platformId: profile.id,
      postedAt: new Date(),
    } satisfies PostResult;
  });

export const facebookPublisher: PlatformPublisher = {
  id: "FACEBOOK",
  publish: (ctx: PublishContext) =>
    getProfile(ctx.socialProviderId).pipe(
      Effect.flatMap((profile) => publishContent(ctx, profile))
    ),
};
