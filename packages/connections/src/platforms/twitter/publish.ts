import type {
  MediaType,
  SocialPublishInputType,
  TwitterSettings,
} from "@delulu/core/publishing/post";
import {
  parseTwitterPostId,
  validateTwitterContent,
} from "@delulu/core/publishing/twitter";
import { Client } from "@xdevplatform/xdk";
import axios from "axios";
import { Duration, Effect } from "effect";
import {
  ambiguousPublish,
  type ConnectionError,
  fromUnknownCreate,
  fromUnknownHttp,
  invalidMedia,
  isDefinitePublishFailure,
  mediaProcessingError,
  mediaProcessingTimeout,
  networkError,
  profileNotFound,
  publishRejected,
} from "../../errors";
import {
  requirePublishAccess,
  savePublishProgress,
} from "../../publish-progress";
import {
  inspectMedia,
  type MediaSource,
  readMediaRange,
} from "../../remote-media";
import { ConnectionStore } from "../../services/connection-store";
import { ensureFreshCredentials } from "../../services/token-service";
import { isPostId, publishThread } from "../../thread-checkpoint";
import type {
  PlatformPublisher,
  PostResult,
  PublishContext,
} from "../../types";
import { articleCheckpoint, articleOwner } from "./article-checkpoint";
import { PROVIDER } from "./constants";
import { twitterMediaErrors } from "./rules";

const PARAGRAPH_BREAK = /\r?\n/;
const POLL_MAX_ATTEMPTS = 30;
const CHUNK_SIZE = 5 * 1024 * 1024; // 5MB

interface TwitterProfile {
  profileId: string;
  id: string;
  accessToken: string;
  username?: string;
}

const twitterResult = (
  profile: TwitterProfile,
  postId: string,
  platformPostId: string
): PostResult => ({
  platformPostId,
  postId,
  platformId: profile.id,
  platformPostUrl: `https://x.com/${profile.username ?? "unknown"}/status/${platformPostId}`,
  postedAt: new Date(),
});

interface Tweet {
  text: string;
  media: MediaType[];
  order: number;
}

type MediaCategory = "tweet_image" | "tweet_gif" | "tweet_video";

// ── MIME helpers (ported verbatim) ────────────────────────────────────────────

const URL_SUFFIX = /[?#]/;
const getMimeType = (url: string): string => {
  const ext = url.split(URL_SUFFIX, 1)[0].split(".").pop()?.toLowerCase();
  const mimeMap: Record<string, string> = {
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    png: "image/png",
    gif: "image/gif",
    webp: "image/webp",
    mp4: "video/mp4",
    mov: "video/quicktime",
    webm: "video/webm",
  };
  return mimeMap[ext || ""] || "application/octet-stream";
};

const getMediaCategory = (mimeType: string): MediaCategory => {
  if (mimeType === "image/gif") {
    return "tweet_gif";
  }
  if (mimeType.startsWith("image/")) {
    return "tweet_image";
  }
  if (mimeType.startsWith("video/")) {
    return "tweet_video";
  }
  return "tweet_image";
};

// ── Profile ─────────────────────────────────────────────────────────────────

const getProfile = (
  socialProviderId: string
): Effect.Effect<TwitterProfile, ConnectionError, ConnectionStore> =>
  Effect.gen(function* () {
    const store = yield* ConnectionStore;
    const profile =
      yield* store.getSocialProviderWithDecryptedTokens(socialProviderId);
    if (
      !(profile?.accessToken && profile.profileId) ||
      profile._id !== socialProviderId ||
      profile.socialType !== "TWITTER"
    ) {
      return yield* Effect.fail(profileNotFound(PROVIDER));
    }
    const { accessToken } = yield* ensureFreshCredentials(
      socialProviderId,
      profile
    );
    return {
      id: profile._id,
      profileId: profile.profileId,
      accessToken,
      username: profile.username ?? undefined,
    };
  });

// ── Media download + upload ───────────────────────────────────────────────────

const oneShotUpload = (
  client: Client,
  buffer: Buffer,
  mediaCategory: MediaCategory
): Effect.Effect<string, ConnectionError> =>
  Effect.gen(function* () {
    const response = yield* Effect.tryPromise({
      try: () =>
        client.media.upload({
          media: buffer.toString("base64"),
          mediaCategory,
        }),
      catch: (e) => fromUnknownHttp(PROVIDER, e),
    });
    if (!response.data?.id) {
      return yield* Effect.fail(invalidMedia(PROVIDER, "image upload failed"));
    }
    return response.data.id as string;
  });

const initializeChunkedUpload = (
  client: Client,
  totalBytes: number,
  mimeType: string,
  mediaCategory: MediaCategory
): Effect.Effect<string, ConnectionError> =>
  Effect.gen(function* () {
    const response = yield* Effect.tryPromise({
      try: () =>
        client.media.initializeUpload({
          totalBytes,
          // MIME is derived from a validated media URL at this boundary.
          mediaType: mimeType as
            | "video/mp4"
            | "video/webm"
            | "video/quicktime"
            | "image/jpeg"
            | "image/gif"
            | "image/png"
            | "image/webp",
          mediaCategory,
        }),
      catch: () => networkError(PROVIDER, "media upload initialization"),
    });
    if (!response.data?.id) {
      return yield* Effect.fail(
        invalidMedia(PROVIDER, "media upload initialization failed")
      );
    }
    return response.data.id as string;
  });

interface UploadTarget {
  client: Client;
  beforeWrite: Effect.Effect<void, ConnectionError>;
}

const uploadChunks = (
  { client, beforeWrite }: UploadTarget,
  mediaId: string,
  source: MediaSource
): Effect.Effect<void, ConnectionError> => {
  const fileSize = source.size;
  const totalChunks = Math.ceil(fileSize / CHUNK_SIZE);

  return Effect.gen(function* () {
    for (let i = 0; i < totalChunks; i++) {
      const start = i * CHUNK_SIZE;
      const end = Math.min(start + CHUNK_SIZE, fileSize);
      const bytes = yield* Effect.tryPromise({
        try: () => readMediaRange(source, start, end - 1),
        catch: (error) => fromUnknownHttp(PROVIDER, error),
      });
      yield* beforeWrite;
      yield* Effect.tryPromise({
        try: () =>
          client.media.appendUpload(mediaId, {
            media: Buffer.from(
              bytes.buffer,
              bytes.byteOffset,
              bytes.byteLength
            ).toString("base64"),
            segmentIndex: i,
          }),
        catch: (error) => fromUnknownHttp(PROVIDER, error),
      });
    }
  });
};

const finalizeUpload = (
  client: Client,
  mediaId: string
): Effect.Effect<{ processingRequired: boolean }, ConnectionError> =>
  Effect.tryPromise({
    try: () => client.media.finalizeUpload(mediaId),
    catch: () => networkError(PROVIDER, "media finalization"),
  }).pipe(
    Effect.map((response) => ({
      processingRequired: !!response.data?.processingInfo,
    }))
  );

const waitForProcessing = (
  client: Client,
  mediaId: string,
  attempt = 0
): Effect.Effect<void, ConnectionError> =>
  Effect.gen(function* () {
    if (attempt >= POLL_MAX_ATTEMPTS) {
      return yield* Effect.fail(mediaProcessingTimeout(PROVIDER));
    }

    const response = yield* Effect.tryPromise({
      try: () => client.media.getUploadStatus(mediaId),
      catch: () => networkError(PROVIDER, "status check"),
    });

    const processingInfo = response.data?.processingInfo;
    if (!processingInfo) {
      return; // no processing info → treated as complete
    }

    if (processingInfo.state === "succeeded") {
      return;
    }
    if (processingInfo.state === "failed") {
      return yield* Effect.fail(
        mediaProcessingError(
          PROVIDER,
          // biome-ignore lint/suspicious/noExplicitAny: XDK processing_info type doesn't include error field
          (processingInfo as any).error?.message
        )
      );
    }

    const waitMs = Math.max((processingInfo.checkAfterSecs ?? 10) * 1000, 1000);
    yield* Effect.sleep(Duration.millis(waitMs));
    return yield* waitForProcessing(client, mediaId, attempt + 1);
  });

const uploadMediaToTwitter = (
  item: MediaType,
  target: UploadTarget,
  count: number
): Effect.Effect<string, ConnectionError> =>
  Effect.gen(function* () {
    const { client, beforeWrite } = target;
    const fileUrl = item.url;
    if (!fileUrl) {
      return yield* invalidMedia(PROVIDER, "Missing media URL");
    }
    const source = yield* Effect.tryPromise({
      try: () => inspectMedia(fileUrl),
      catch: (e) => fromUnknownHttp(PROVIDER, e),
    });
    const { size, mimeType: declared } = source;
    const type = declared.split(";")[0].trim().toLowerCase();
    const mimeType =
      type === "application/octet-stream" ? getMimeType(fileUrl) : type;
    if (mimeType === "image/gif" && count !== 1) {
      return yield* invalidMedia(PROVIDER, "GIFs must be uploaded alone");
    }
    const video = item.mediaType === "VIDEO";
    if (
      !(
        video
          ? ["video/mp4", "video/webm", "video/quicktime"]
          : ["image/jpeg", "image/png", "image/gif", "image/webp"]
      ).includes(mimeType)
    ) {
      return yield* invalidMedia(
        PROVIDER,
        "Unsupported or mismatched X media type"
      );
    }
    const mediaCategory = getMediaCategory(mimeType);
    const isSmallImage =
      mimeType.startsWith("image/") &&
      mimeType !== "image/gif" &&
      size <= 5 * 1024 * 1024;

    if (isSmallImage) {
      const bytes = yield* Effect.tryPromise({
        try: () => readMediaRange(source, 0, size - 1),
        catch: (e) => fromUnknownHttp(PROVIDER, e),
      });
      yield* beforeWrite;
      return yield* oneShotUpload(client, Buffer.from(bytes), mediaCategory);
    }

    yield* beforeWrite;
    const mediaId = yield* initializeChunkedUpload(
      client,
      size,
      mimeType,
      mediaCategory
    );
    yield* uploadChunks(target, mediaId, source);
    yield* beforeWrite;
    const { processingRequired } = yield* finalizeUpload(client, mediaId);
    if (processingRequired) {
      yield* waitForProcessing(client, mediaId);
    }
    return mediaId;
  });

const uploadTweetMedia = (
  media: MediaType[],
  target: UploadTarget
): Effect.Effect<string[], ConnectionError> => {
  if (!media.length) {
    return Effect.succeed([]);
  }

  return Effect.forEach(
    media,
    (item) =>
      Effect.gen(function* () {
        const id = yield* uploadMediaToTwitter(item, target, media.length);
        const text = item.altText?.trim();
        if (text) {
          yield* target.beforeWrite;
          const result = yield* Effect.tryPromise({
            try: () =>
              target.client.media.createMetadata({
                id,
                metadata: { altText: { text } },
              }),
            catch: (error) => fromUnknownHttp(PROVIDER, error),
          });
          if (result.data?.id !== id || result.errors?.length) {
            return yield* mediaProcessingError(
              PROVIDER,
              "X did not confirm the media description"
            );
          }
        }
        return id;
      }),
    { concurrency: 1 }
  );
};

// ── Tweets / thread ────────────────────────────────────────────────────────────

const validateAndSortTweets = (
  content: SocialPublishInputType["content"]
): Effect.Effect<Tweet[], ConnectionError> => {
  if (!content.length) {
    return Effect.fail(invalidMedia(PROVIDER, "No content to publish"));
  }

  const tweets: Tweet[] = content
    .map((tweet) => ({
      text: tweet.text,
      media: tweet.media,
      order: tweet.order,
    }))
    .sort((a, b) => a.order - b.order);

  return Effect.succeed(tweets);
};

const postTweet = (
  tweet: Tweet,
  target: UploadTarget,
  beforeCreate: Effect.Effect<void, ConnectionError>,
  replyToTweetId?: string,
  settings?: TwitterSettings
): Effect.Effect<string, ConnectionError> =>
  Effect.gen(function* () {
    const mediaIds = yield* uploadTweetMedia(tweet.media, target);
    const parent =
      replyToTweetId ??
      (settings?.replyToTweetId
        ? parseTwitterPostId(settings.replyToTweetId)
        : undefined);
    const tweetData = {
      text: tweet.text,
      ...(!replyToTweetId && settings?.quoteTweetId?.trim()
        ? { quoteTweetId: parseTwitterPostId(settings.quoteTweetId) }
        : {}),
      ...(!replyToTweetId && settings?.poll
        ? {
            poll: {
              options: [...settings.poll.options],
              durationMinutes: settings.poll.durationMinutes,
            },
          }
        : {}),
      ...(settings && settings.replyRestriction !== "everyone"
        ? {
            replySettings:
              settings.replyRestriction === "mentioned"
                ? ("mentionedUsers" as const)
                : settings.replyRestriction,
          }
        : {}),
      ...(parent ? { reply: { inReplyToTweetId: parent } } : {}),
      ...(mediaIds.length > 0 && { media: { mediaIds } }),
    };

    yield* beforeCreate;
    const response = yield* Effect.tryPromise({
      try: () => target.client.posts.create(tweetData),
      catch: (e) => fromUnknownCreate(PROVIDER, e),
    });
    if (!response?.data?.id || response.errors?.length) {
      return yield* ambiguousPublish(PROVIDER);
    }
    return response.data.id;
  });

const publishTwitterThread = (
  tweets: Tweet[],
  profile: TwitterProfile,
  settings: TwitterSettings,
  ctx: PublishContext,
  target: UploadTarget
): Effect.Effect<PostResult, ConnectionError> =>
  Effect.gen(function* () {
    const {
      content: { postId },
      providerState,
      persistProviderState,
    } = ctx;
    const publishedSegmentIds = yield* publishThread({
      provider: PROVIDER,
      segments: tweets,
      state: providerState,
      persist: persistProviderState,
      target: {
        platform: "TWITTER",
        postId,
        connectionId: profile.id,
        profileId: profile.profileId,
      },
      publish: (tweet, parent, beforeCreate) =>
        postTweet(
          tweet,
          target,
          persistProviderState ? beforeCreate : target.beforeWrite,
          parent,
          settings
        ),
    });

    const firstTweetId = publishedSegmentIds[0];
    if (!firstTweetId) {
      return yield* Effect.fail(
        publishRejected(PROVIDER, "post creation returned no ID")
      );
    }

    return twitterResult(profile, postId, firstTweetId);
  });

// ── Orchestration ────────────────────────────────────────────────────────────

const publishTwitterArticle = Effect.fn("publishTwitterArticle")(function* (
  ctx: PublishContext,
  settings: TwitterSettings,
  profile: TwitterProfile,
  target: UploadTarget
): Effect.fn.Return<PostResult, ConnectionError> {
  const { content, providerState, persistProviderState } = ctx;
  if (!persistProviderState) {
    return yield* publishRejected(
      PROVIDER,
      "Durable Article progress is unavailable"
    );
  }
  const segment = content.content[0];
  if (!segment) {
    return yield* publishRejected(PROVIDER, "No Article body to publish");
  }
  const { client } = target;
  const articleTarget = articleOwner.safeParse({
    postId: content.postId,
    connectionId: profile.id,
    profileId: profile.profileId,
  }).data;
  if (!articleTarget) {
    return yield* ambiguousPublish(PROVIDER);
  }
  const saved =
    providerState && articleCheckpoint(providerState, articleTarget);
  if (!saved && providerState && Object.keys(providerState).length) {
    return yield* ambiguousPublish(PROVIDER);
  }
  if (saved?.articlePostId) {
    return twitterResult(profile, content.postId, saved.articlePostId);
  }
  const save = (state: Record<string, unknown>, beforePublishTo?: string) =>
    savePublishProgress(PROVIDER, persistProviderState, state, beforePublishTo);
  let articleId = saved?.articleId;
  if (!articleId) {
    const mediaIds = yield* uploadTweetMedia(segment.media, target);
    yield* target.beforeWrite;
    const draft = yield* Effect.tryPromise({
      try: () =>
        client.articles.articleCreateDraft({
          title: (settings.articleTitle ?? "").trim(),
          contentState: {
            blocks: segment.text
              .split(PARAGRAPH_BREAK)
              .map((text) => ({ text, type: "unstyled" as const })),
            entities: [],
          },
          ...(mediaIds[0]
            ? {
                coverMedia: {
                  mediaId: mediaIds[0],
                  mediaCategory: "tweet_image",
                },
              }
            : {}),
        }),
      catch: (error) => fromUnknownCreate(PROVIDER, error),
    });
    if (!isPostId(draft?.data?.id) || draft.errors?.length) {
      return yield* ambiguousPublish(PROVIDER);
    }
    articleId = draft.data.id;
    yield* save({ articleTarget, articleId });
  }
  const progress = { articleTarget, articleId };
  yield* save(
    { ...progress, publishingArticle: true },
    articleTarget.profileId
  );
  const published = yield* Effect.tryPromise({
    try: () => client.articles.articlePublish(progress.articleId),
    catch: (error) => fromUnknownCreate(PROVIDER, error),
  }).pipe(Effect.result);
  if (published._tag === "Failure") {
    if (isDefinitePublishFailure(published.failure)) {
      yield* save(progress);
    }
    return yield* published.failure;
  }
  const articlePostId = published.success?.data?.postId;
  if (!isPostId(articlePostId) || published.success.errors?.length) {
    return yield* ambiguousPublish(PROVIDER);
  }
  yield* save({ ...progress, articlePostId });
  return twitterResult(profile, content.postId, articlePostId);
});

const publishContent = Effect.fn("publishTwitterContent")(function* (
  ctx: PublishContext,
  profile: TwitterProfile
): Effect.fn.Return<PostResult, ConnectionError> {
  const { content } = ctx;
  if (
    content.socialProviderId !== profile.id ||
    (content.providerSettings &&
      (content.providerSettings.type !== "TWITTER" ||
        content.providerSettings.socialProviderId !== profile.id))
  ) {
    return yield* publishRejected(
      PROVIDER,
      "Invalid X settings for this account"
    );
  }
  const settings =
    content.providerSettings?.type === "TWITTER"
      ? content.providerSettings.settings
      : { replyRestriction: "everyone" as const };
  const errors = validateTwitterContent(settings, content.content);
  if (errors.length) {
    return yield* publishRejected(PROVIDER, errors.join("; "));
  }
  for (const segment of content.content) {
    const { media } = segment;
    const issues = twitterMediaErrors(media);
    if (issues.length || media.some((item) => !item.url?.trim())) {
      return yield* invalidMedia(
        PROVIDER,
        issues.join(". ") || "Missing media URL"
      );
    }
  }
  const target = {
    client: new Client({ accessToken: profile.accessToken }),
    beforeWrite: requirePublishAccess(ctx, PROVIDER, profile.profileId),
  };
  if (settings.format === "article") {
    return yield* publishTwitterArticle(ctx, settings, profile, target);
  }
  const tweets = yield* validateAndSortTweets(content.content);
  return yield* publishTwitterThread(tweets, profile, settings, ctx, target);
});

export const twitterPublisher: PlatformPublisher = {
  id: "TWITTER",
  checkpointsSegments: true,
  publish: (ctx: PublishContext) =>
    getProfile(ctx.socialProviderId).pipe(
      Effect.flatMap((profile) => publishContent(ctx, profile))
    ),
};
