import {
  getValidMediaUrls,
  type MediaType,
} from "@delulu/core/publishing/post";
import axios from "axios";
import { Duration, Effect } from "effect";
import {
  ambiguousPublish,
  type ConnectionError,
  fromUnknownCreate,
  fromUnknownHttp,
  invalidMedia,
  mediaProcessingTimeout,
  profileNotFound,
  publishRejected,
} from "../../errors";
import { publishSegments } from "../../segment-checkpoints";
import { ConnectionStore } from "../../services/connection-store";
import type {
  PlatformPublisher,
  PostResult,
  PublishContext,
} from "../../types";
import { GRAPH_VERSION, PROVIDER } from "./constants";
import { threadsRules } from "./rules";

const REQUEST_TIMEOUT = 30_000;
const POLL_MAX_ATTEMPTS = 30;
const POLL_INTERVAL_MS = 3000;
const urlRegex =
  /https?:\/\/(www\.)?[-a-zA-Z0-9@:%._+~#=]{1,256}\.[a-zA-Z0-9()]{1,6}\b([-a-zA-Z0-9()@:%_+.~#?&//=]*)/;

interface ThreadsProfile {
  id: string;
  profileId: string;
  accessToken: string;
}
interface Container {
  id: string;
}

const base = (profileId: string) =>
  `https://graph.threads.net/${GRAPH_VERSION}/${profileId}`;

const isSegmentId = (id: unknown): id is string =>
  typeof id === "string" && id.trim().length > 0;

const post = (
  url: string,
  publishing = false
): Effect.Effect<Container, ConnectionError> =>
  Effect.tryPromise({
    try: () =>
      axios
        .post<Container>(url, undefined, { timeout: REQUEST_TIMEOUT })
        .then((r) => r.data),
    catch: (e) =>
      publishing
        ? fromUnknownCreate(PROVIDER, e)
        : fromUnknownHttp(PROVIDER, e),
  }).pipe(
    Effect.flatMap((result) => {
      if (isSegmentId(result?.id)) {
        return Effect.succeed(result);
      }
      return Effect.fail(
        publishing
          ? ambiguousPublish(PROVIDER)
          : publishRejected(PROVIDER, "Missing container ID")
      );
    })
  );

const getProfile = (
  socialProviderId: string
): Effect.Effect<ThreadsProfile, ConnectionError, ConnectionStore> =>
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
    };
  });

const createMediaContainer = (
  media: MediaType | null,
  profile: ThreadsProfile,
  text: string,
  options: { isCarouselItem?: boolean; replyToId?: string } = {}
): Effect.Effect<Container, ConnectionError> => {
  const params = new URLSearchParams({
    access_token: profile.accessToken,
    ...(options.isCarouselItem ? {} : { text }),
  });

  if (media?.url) {
    const mediaType = media.mediaType === "VIDEO" ? "VIDEO" : "IMAGE";
    params.append("media_type", mediaType);
    params.append(mediaType === "VIDEO" ? "video_url" : "image_url", media.url);
    if (media.altText) {
      params.append("alt_text", media.altText);
    }
    if (options.isCarouselItem) {
      params.append("is_carousel_item", "true");
    }
  } else {
    params.append("media_type", "TEXT");
    const urlMatch = text.match(urlRegex);
    if (urlMatch) {
      params.append("link_attachment", urlMatch[0]);
    }
  }
  if (options.replyToId) {
    params.append("reply_to_id", options.replyToId);
  }

  return post(`${base(profile.profileId)}/threads?${params.toString()}`);
};

const createCarouselContainer = (
  childrenIds: string[],
  profile: ThreadsProfile,
  text: string,
  replyToId?: string
): Effect.Effect<Container, ConnectionError> => {
  const params = new URLSearchParams({
    access_token: profile.accessToken,
    media_type: "CAROUSEL",
    children: childrenIds.join(","),
    ...(replyToId ? { reply_to_id: replyToId } : {}),
    text,
  });
  return post(`${base(profile.profileId)}/threads?${params.toString()}`);
};

const waitForProcessing = (
  containerId: string,
  accessToken: string,
  attempt = 0
): Effect.Effect<void, ConnectionError> =>
  Effect.gen(function* () {
    if (attempt >= POLL_MAX_ATTEMPTS) {
      return yield* Effect.fail(mediaProcessingTimeout(PROVIDER));
    }
    // Retry transient container reads without swallowing authorization failures.
    const statusData = yield* Effect.tryPromise({
      try: () =>
        axios
          .get(`https://graph.threads.net/${GRAPH_VERSION}/${containerId}`, {
            timeout: REQUEST_TIMEOUT,
            params: {
              access_token: accessToken,
              fields: "status,error_message",
            },
          })
          .then((r) => r.data as { status?: string; error_message?: string }),
      catch: (e) => fromUnknownHttp(PROVIDER, e),
    }).pipe(Effect.result);
    if (statusData._tag === "Failure" && !statusData.failure.retryable) {
      return yield* statusData.failure;
    }
    const data = statusData._tag === "Success" ? statusData.success : undefined;
    const status = data?.status;
    if (status === "FINISHED") {
      return;
    }
    if (status === "ERROR" || status === "EXPIRED") {
      return yield* Effect.fail(
        publishRejected(PROVIDER, data?.error_message ?? status)
      );
    }
    yield* Effect.sleep(Duration.millis(POLL_INTERVAL_MS));
    return yield* waitForProcessing(containerId, accessToken, attempt + 1);
  });

const publishContainer = (
  creationId: string,
  profile: ThreadsProfile
): Effect.Effect<{ id: string }, ConnectionError> => {
  const params = new URLSearchParams({
    creation_id: creationId,
    access_token: profile.accessToken,
  });
  return post(
    `${base(profile.profileId)}/threads_publish?${params.toString()}`,
    true
  );
};

const getPostDetails = (
  mediaId: string,
  accessToken: string
): Effect.Effect<{ permalink: string }, ConnectionError> =>
  Effect.tryPromise({
    try: () =>
      axios
        .get(`https://graph.threads.net/${GRAPH_VERSION}/${mediaId}`, {
          timeout: REQUEST_TIMEOUT,
          params: {
            fields: "id,permalink",
            access_token: accessToken,
          },
        })
        .then((r) => r.data as { permalink: string }),
    catch: (e) => fromUnknownHttp(PROVIDER, e),
  });

const processPost = (
  post_: { text: string; media: MediaType[] },
  profile: ThreadsProfile,
  replyToId?: string
): Effect.Effect<string, ConnectionError> =>
  Effect.gen(function* () {
    const validation = threadsRules.validate({
      text: post_.text,
      media: post_.media,
    });
    if (!validation.valid) {
      return yield* invalidMedia(PROVIDER, validation.errors.join(". "));
    }
    const validMedia = getValidMediaUrls(post_.media) as MediaType[];

    let container: Container;
    if (validMedia.length > 1) {
      const items = yield* Effect.all(
        validMedia.map((media) =>
          Effect.gen(function* () {
            const item = yield* createMediaContainer(
              media,
              profile,
              post_.text,
              { isCarouselItem: true }
            );
            if (media.mediaType === "VIDEO") {
              yield* waitForProcessing(item.id, profile.accessToken);
            }
            return item.id;
          })
        ),
        { concurrency: 4 }
      );
      container = yield* createCarouselContainer(
        items,
        profile,
        post_.text,
        replyToId
      );
    } else {
      container = yield* createMediaContainer(
        validMedia[0] ?? null,
        profile,
        post_.text,
        { replyToId }
      );
    }
    yield* waitForProcessing(container.id, profile.accessToken);
    const published = yield* publishContainer(container.id, profile);
    return published.id;
  });

const publishContent = (
  ctx: PublishContext,
  profile: ThreadsProfile
): Effect.Effect<PostResult, ConnectionError> =>
  Effect.gen(function* () {
    const { content, persistProviderState } = ctx;
    const posts = [...content.content].sort((a, b) => a.order - b.order);
    if (posts.length === 0) {
      return yield* Effect.fail(
        invalidMedia(PROVIDER, "No content to publish")
      );
    }

    const ids = yield* publishSegments({
      provider: PROVIDER,
      segments: posts,
      stored: ctx.providerState?.publishedSegmentIds,
      isReceipt: isSegmentId,
      persist: persistProviderState
        ? (publishedSegmentIds) => persistProviderState({ publishedSegmentIds })
        : undefined,
      publish: (segment, previous) =>
        processPost(segment, profile, previous.at(-1)),
    });
    const firstPostId = ids[0];
    if (!firstPostId) {
      return yield* ambiguousPublish(PROVIDER);
    }
    // A permalink lookup cannot invalidate an acknowledged publication.
    const details = yield* getPostDetails(
      firstPostId,
      profile.accessToken
    ).pipe(Effect.option);
    return {
      platformPostId: firstPostId,
      postId: content.postId,
      platformId: profile.id,
      platformPostUrl:
        details._tag === "Some" ? (details.value?.permalink ?? "") : "",
      postedAt: new Date(),
    } satisfies PostResult;
  });

export const threadsPublisher: PlatformPublisher = {
  id: "THREADS",
  checkpointsSegments: true,
  publish: (ctx: PublishContext) =>
    getProfile(ctx.socialProviderId).pipe(
      Effect.flatMap((profile) => publishContent(ctx, profile))
    ),
};
