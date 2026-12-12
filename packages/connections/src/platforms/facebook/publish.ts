import {
  facebookLinkIssue,
  facebookPageAudienceIssue,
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
import { ConnectionStore } from "../../services/connection-store";
import type {
  PlatformPublisher,
  PostResult,
  PublishContext,
} from "../../types";
import { reelCheckpoint } from "./checkpoint";
import {
  GRAPH_VERSION,
  POLL_INTERVAL_MS,
  POLL_MAX_ATTEMPTS,
  PROVIDER,
} from "./constants";
import { facebookRules } from "./rules";

const REQUEST_TIMEOUT = 30_000;
const graph = (path: string) =>
  `https://graph.facebook.com/${GRAPH_VERSION}/${path}`;

interface FacebookProfile {
  id: string;
  profileId: string;
  accessToken: string;
  username: string;
}
interface FacebookMediaUploadResponse {
  id: string;
  upload_url?: string;
}
interface FacebookVideoInitResponse {
  videoId: string;
  uploadUrl: string;
}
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
    if (!(profile?.accessToken && profile.profileId)) {
      return yield* Effect.fail(profileNotFound(PROVIDER));
    }
    return {
      id: profile._id,
      profileId: profile.profileId,
      accessToken: profile.accessToken,
      username: profile.username ?? "",
    };
  });

// ── Photo upload ─────────────────────────────────────────────────────────────

const uploadPhoto = (
  media: MediaType,
  profile: FacebookProfile
): Effect.Effect<string, ConnectionError> => {
  if (!media.url) {
    return Effect.fail(invalidMedia(PROVIDER, "Media URL is required"));
  }
  const params = new URLSearchParams({
    access_token: profile.accessToken,
    url: media.url,
    published: "false",
    temporary: "false",
  });
  return Effect.tryPromise({
    try: () =>
      axios
        .post<FacebookMediaUploadResponse>(
          `${graph(`${profile.profileId}/photos`)}?${params.toString()}`,
          undefined,
          { timeout: REQUEST_TIMEOUT }
        )
        .then((r) => r.data?.id),
    catch: (e) => fromUnknownHttp(PROVIDER, e),
  }).pipe(
    Effect.flatMap((id) =>
      typeof id === "string" && id.trim()
        ? Effect.succeed(id)
        : Effect.fail(mediaProcessingError(PROVIDER, "Missing photo ID"))
    )
  );
};

// ── Reel (video) upload ──────────────────────────────────────────────────────

const initializeReelUpload = (
  profile: FacebookProfile
): Effect.Effect<FacebookVideoInitResponse, ConnectionError> =>
  Effect.gen(function* () {
    const data = yield* Effect.tryPromise({
      try: () =>
        axios
          .post(
            graph(`${profile.profileId}/video_reels`),
            {
              upload_phase: "start",
              access_token: profile.accessToken,
            },
            { timeout: REQUEST_TIMEOUT }
          )
          .then((r) => r.data as { video_id?: string; upload_url?: string }),
      catch: (e) => fromUnknownHttp(PROVIDER, e),
    });
    const { video_id: videoId, upload_url: uploadUrl } = data ?? {};
    if (!(videoId && uploadUrl)) {
      return yield* Effect.fail(
        mediaProcessingError(PROVIDER, "Reel init missing video_id/upload_url")
      );
    }
    return { videoId, uploadUrl };
  });

const uploadReelContent = (
  uploadUrl: string,
  videoUrl: string,
  accessToken: string
): Effect.Effect<void, ConnectionError> =>
  Effect.gen(function* () {
    yield* Effect.tryPromise({
      try: async () => {
        const deadline = AbortSignal.timeout(5 * 60_000);
        const source = await fetch(videoUrl, { signal: deadline });
        if (!(source.ok && source.body)) {
          await source.body?.cancel();
          throw new Error(`Video fetch returned ${source.status}`);
        }
        const size = source.headers.get("content-length");
        if (!size) {
          await source.body.cancel();
          throw new Error("Video size unavailable");
        }
        const response = await fetch(uploadUrl, {
          method: "POST",
          body: source.body,
          signal: deadline,
          duplex: "half",
          headers: {
            Authorization: `OAuth ${accessToken}`,
            "content-type": "application/octet-stream",
            file_size: size,
            offset: "0",
          },
        } as RequestInit).catch(async (error) => {
          await source.body?.cancel().catch(() => undefined);
          throw error;
        });
        if (!response.ok) {
          await response.body?.cancel();
          throw new Error(`Video upload returned ${response.status}`);
        }
        await response.body?.cancel();
      },
      catch: (error) => fromUnknownHttp(PROVIDER, error),
    });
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
              access_token: profile.accessToken,
              video_state: "PUBLISHED",
            },
            { timeout: REQUEST_TIMEOUT }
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
  accessToken: string
): Effect.Effect<FacebookVideoStatus, ConnectionError> =>
  Effect.tryPromise({
    try: () =>
      axios
        .get(graph(videoId), {
          timeout: REQUEST_TIMEOUT,
          params: {
            fields: "status,id,title,description,updated_time",
            access_token: accessToken,
          },
        })
        .then((r) => r.data.status as FacebookVideoStatus),
    catch: (e) => fromUnknownHttp(PROVIDER, e),
  });

const checkPublication = (
  videoId: string,
  accessToken: string
): Effect.Effect<boolean, ConnectionError> =>
  Effect.gen(function* () {
    const status = yield* checkVideoStatus(videoId, accessToken);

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
      persist
        ? Effect.tryPromise({
            try: () =>
              persist({
                facebookReelId: videoId,
                facebookPageId: profile.profileId,
                facebookPolls: polls,
              }),
            catch: () => ambiguousPublish(PROVIDER),
          })
        : Effect.void;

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
      const { videoId, uploadUrl } = yield* initializeReelUpload(profile);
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
      yield* uploadReelContent(uploadUrl, media.url, profile.accessToken);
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
      const published = yield* checkPublication(
        videoId,
        profile.accessToken
      ).pipe(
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
  const data: Record<string, string | { media_fbid: string }[]> = {
    access_token: profile.accessToken,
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
          timeout: REQUEST_TIMEOUT,
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
        })
        .then((r) => r.data),
    catch: (e) => fromUnknownCreate(PROVIDER, e),
  });
};

const getPostDetails = (
  postId: string,
  accessToken: string
): Effect.Effect<FacebookPostDetails, ConnectionError> =>
  Effect.tryPromise({
    try: () =>
      axios
        .get<FacebookPostDetails>(graph(postId), {
          timeout: REQUEST_TIMEOUT,
          params: { access_token: accessToken, fields: "id,permalink_url" },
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
    if (!firstContent) {
      return yield* Effect.fail(
        invalidMedia(PROVIDER, "No content to publish")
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
        platformPostId: videoId,
        postId: content.postId,
        platformId: profile.id,
        platformPostUrl: `https://www.facebook.com/${profile.profileId}/videos/${videoId}`,
        postedAt: new Date(),
      } satisfies PostResult;
    }

    // Otherwise create a feed post for photos/text.
    const mediaIds = yield* Effect.all(
      validMedia.map((media) => uploadPhoto(media, profile)),
      { concurrency: 4 }
    );
    const postResponse = yield* createFeedPost(
      profile,
      firstContent.text,
      mediaIds,
      destinationLink
    );
    if (typeof postResponse?.id !== "string" || !postResponse.id.trim()) {
      return yield* Effect.fail(ambiguousPublish(PROVIDER));
    }
    const postDetails = yield* getPostDetails(
      postResponse.id,
      profile.accessToken
    ).pipe(Effect.option);
    return {
      platformPostId: postResponse.id,
      postId: content.postId,
      platformId: profile.id,
      platformPostUrl:
        postDetails._tag === "Some"
          ? (postDetails.value?.permalink_url ?? "")
          : "",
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
