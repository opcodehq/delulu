import { facebookPageAudienceIssue } from "@delulu/core/publishing/facebook";
import type {
  MediaType,
  SocialPublishInputType,
} from "@delulu/core/publishing/post";
import axios from "axios";
import { Duration, Effect } from "effect";
import {
  ambiguousPublish,
  type ConnectionError,
  fromUnknownCreate,
  fromUnknownHttp,
  invalidMedia,
  mediaProcessingError,
  mediaProcessingTimeout,
  profileNotFound,
} from "../../errors";
import { ConnectionStore } from "../../services/connection-store";
import type {
  PlatformPublisher,
  PostResult,
  PublishContext,
} from "../../types";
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

const waitForVideoProcessing = (
  videoId: string,
  accessToken: string,
  attempt = 0
): Effect.Effect<void, ConnectionError> =>
  Effect.gen(function* () {
    if (attempt >= POLL_MAX_ATTEMPTS) {
      return yield* Effect.fail(mediaProcessingTimeout(PROVIDER));
    }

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
      return;
    }
    if (
      publication?.publish_status === "draft" ||
      publication?.publish_status === "scheduled"
    ) {
      return yield* Effect.fail(ambiguousPublish(PROVIDER));
    }

    yield* Effect.sleep(Duration.millis(POLL_INTERVAL_MS));
    return yield* waitForVideoProcessing(videoId, accessToken, attempt + 1);
  });

const processReelMedia = (
  media: MediaType,
  profile: FacebookProfile,
  text: string
): Effect.Effect<string, ConnectionError> => {
  if (!media.url) {
    return Effect.fail(invalidMedia(PROVIDER, "Video URL is required"));
  }
  const videoUrl = media.url;
  return initializeReelUpload(profile).pipe(
    Effect.flatMap(({ videoId, uploadUrl }) =>
      uploadReelContent(uploadUrl, videoUrl, profile.accessToken).pipe(
        Effect.flatMap(() => publishReel(profile, videoId, text)),
        Effect.flatMap(() =>
          waitForVideoProcessing(videoId, profile.accessToken).pipe(
            Effect.mapError((error) =>
              error.code === "MEDIA_PROCESSING_FAILED"
                ? error
                : ambiguousPublish(PROVIDER)
            )
          )
        ),
        Effect.map(() => videoId)
      )
    )
  );
};

const processMedia = (
  media: MediaType,
  profile: FacebookProfile,
  text: string
): Effect.Effect<string, ConnectionError> =>
  media.mediaType === "VIDEO"
    ? processReelMedia(media, profile, text)
    : uploadPhoto(media, profile);

// ── Feed post ────────────────────────────────────────────────────────────────

const createFeedPost = (
  profile: FacebookProfile,
  message: string,
  mediaIds: string[]
): Effect.Effect<FacebookPostResponse, ConnectionError> => {
  const data: Record<string, string | { media_fbid: string }[]> = {
    access_token: profile.accessToken,
    message,
    published: "1",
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
  content: SocialPublishInputType,
  profile: FacebookProfile
): Effect.Effect<PostResult, ConnectionError> =>
  Effect.gen(function* () {
    const firstContent = content.content[0];
    if (!firstContent) {
      return yield* Effect.fail(
        invalidMedia(PROVIDER, "No content to publish")
      );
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
    const mediaIds = yield* Effect.all(
      validMedia.map((media) =>
        processMedia(media, profile, firstContent.text)
      ),
      { concurrency: 4 }
    );

    const hasVideos = validMedia.some((media) => media.mediaType === "VIDEO");

    // Reels are standalone — return the reel info directly.
    if (hasVideos && mediaIds.length > 0) {
      return {
        platformPostId: mediaIds[0],
        postId: content.postId,
        platformId: profile.id,
        platformPostUrl: `https://www.facebook.com/${profile.profileId}/videos/${mediaIds[0]}`,
        postedAt: new Date(),
      } satisfies PostResult;
    }

    // Otherwise create a feed post for photos/text.
    const postResponse = yield* createFeedPost(
      profile,
      firstContent.text,
      mediaIds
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
      Effect.flatMap((profile) => publishContent(ctx.content, profile))
    ),
};
