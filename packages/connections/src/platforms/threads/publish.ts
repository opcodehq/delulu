import { isDestinationLink } from "@delulu/core/publishing/destination-link";
import {
  type MediaType,
  providerSettingSchema,
  type ThreadsSettings,
} from "@delulu/core/publishing/post";
import { threadsPreviewIssue } from "@delulu/core/publishing/threads";
import axios from "axios";
import { Duration, Effect } from "effect";
import {
  ambiguousPublish,
  type ConnectionError,
  fromUnknownHttp,
  invalidMedia,
  mediaProcessingTimeout,
  profileNotFound,
  publishRejected,
} from "../../errors";
import {
  type Container,
  postContainer,
  REQUEST_TIMEOUT,
} from "../../meta-container";
import { ConnectionStore } from "../../services/connection-store";
import { publishThread } from "../../thread-checkpoint";
import type {
  PlatformPublisher,
  PostResult,
  PublishContext,
} from "../../types";
import { GRAPH_VERSION, PROVIDER } from "./constants";
import { threadsRules } from "./rules";

const POLL_MAX_ATTEMPTS = 30;
const POLL_INTERVAL_MS = 3000;
const replyControls = {
  everyone: "everyone",
  following: "accounts_you_follow",
  mentioned: "mentioned_only",
  followers: "followers_only",
} satisfies Record<ThreadsSettings["replyControl"], string>;

function postOptions(settings: ThreadsSettings, replyToId?: string) {
  return {
    reply_control: replyControls[settings.replyControl],
    ...(replyToId
      ? { reply_to_id: replyToId }
      : {
          ...(settings.topicTag ? { topic_tag: settings.topicTag } : {}),
          ...(settings.previewLink
            ? { link_attachment: settings.previewLink }
            : {}),
        }),
  };
}

interface ThreadsProfile {
  id: string;
  profileId: string;
  accessToken: string;
}

const base = (profileId: string) =>
  `https://graph.threads.net/${GRAPH_VERSION}/${profileId}`;

const post = (url: string, publishing = false) =>
  postContainer(PROVIDER, url, publishing);

const getProfile = (
  socialProviderId: string
): Effect.Effect<ThreadsProfile, ConnectionError, ConnectionStore> =>
  Effect.gen(function* () {
    const store = yield* ConnectionStore;
    const profile =
      yield* store.getSocialProviderWithDecryptedTokens(socialProviderId);
    if (
      !(profile?.accessToken && profile.profileId) ||
      profile._id !== socialProviderId ||
      profile.socialType !== "THREADS"
    ) {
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
  options:
    | { isCarouselItem: true }
    | { isCarouselItem: false; settings: ThreadsSettings; replyToId?: string }
): Effect.Effect<Container, ConnectionError> => {
  const params = new URLSearchParams({
    access_token: profile.accessToken,
    ...(options.isCarouselItem
      ? {}
      : { text, ...postOptions(options.settings, options.replyToId) }),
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
  }

  return post(`${base(profile.profileId)}/threads?${params.toString()}`);
};

const createCarouselContainer = (
  childrenIds: string[],
  profile: ThreadsProfile,
  text: string,
  settings: ThreadsSettings,
  replyToId?: string
): Effect.Effect<Container, ConnectionError> => {
  const params = new URLSearchParams({
    access_token: profile.accessToken,
    media_type: "CAROUSEL",
    children: childrenIds.join(","),
    ...postOptions(settings, replyToId),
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
  settings: ThreadsSettings,
  beforeCreate: Effect.Effect<void, ConnectionError>,
  replyToId?: string
): Effect.Effect<string, ConnectionError> =>
  Effect.gen(function* () {
    const validMedia = post_.media;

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
        settings,
        replyToId
      );
    } else {
      container = yield* createMediaContainer(
        validMedia[0] ?? null,
        profile,
        post_.text,
        { isCarouselItem: false, settings, replyToId }
      );
    }
    yield* waitForProcessing(container.id, profile.accessToken);
    yield* beforeCreate;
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

    const saved = content.providerSettings;
    const parsed =
      saved === undefined ? undefined : providerSettingSchema.safeParse(saved);
    if (
      content.socialProviderId !== ctx.socialProviderId ||
      (parsed &&
        (!parsed.success ||
          parsed.data.type !== "THREADS" ||
          parsed.data.socialProviderId !== ctx.socialProviderId))
    ) {
      return yield* invalidMedia(
        PROVIDER,
        "Invalid Threads settings for this account"
      );
    }
    const settings =
      parsed?.data?.type === "THREADS"
        ? parsed.data.settings
        : { replyControl: "everyone" as const };
    const issue = threadsPreviewIssue(
      settings.previewLink,
      Boolean(posts[0]?.media.length)
    );
    if (issue) {
      return yield* invalidMedia(PROVIDER, issue);
    }
    const ids = yield* publishThread({
      provider: PROVIDER,
      segments: posts,
      state: ctx.providerState,
      persist: persistProviderState,
      target: {
        platform: "THREADS",
        postId: content.postId,
        connectionId: profile.id,
        profileId: profile.profileId,
      },
      validatePending: (segment) => {
        const validation = threadsRules.validate(segment);
        if (!validation.valid) {
          return invalidMedia(PROVIDER, validation.errors.join(". "));
        }
        if (!(segment.text.trim() || segment.media.length)) {
          return invalidMedia(PROVIDER, "A Threads post needs text or media");
        }
        if (
          segment.media.some(
            ({ url }) => !(url?.trim() && isDestinationLink(url))
          )
        ) {
          return invalidMedia(
            PROVIDER,
            "Every Threads attachment needs an HTTP or HTTPS URL without credentials"
          );
        }
      },
      publish: (segment, parent, beforeCreate) =>
        processPost(segment, profile, settings, beforeCreate, parent),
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
