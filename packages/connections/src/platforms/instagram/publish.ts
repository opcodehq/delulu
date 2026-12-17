import { instagramContentIssue } from "@delulu/core/publishing/instagram";
import type { ProviderSetting } from "@delulu/core/publishing/post";
import axios from "axios";
import { Duration, Effect } from "effect";
import {
  ambiguousPublish,
  type ConnectionError,
  fromUnknownHttp,
  invalidMedia,
  mediaProcessingError,
  PublishContinuation,
  profileNotFound,
} from "../../errors";
import {
  type Container,
  postContainer,
  REQUEST_TIMEOUT,
} from "../../meta-container";
import { savePublishProgress } from "../../publish-progress";
import { ConnectionStore } from "../../services/connection-store";
import type {
  PlatformPublisher,
  PostResult,
  PublishContext,
} from "../../types";
import {
  type InstagramCheckpoint,
  instagramCheckpoint,
  pollLimit,
} from "./checkpoint";
import { PROVIDER, PUBLISH_GRAPH_VERSION } from "./constants";
import { type InstagramMedia, validateInstagram } from "./rules";

const POLL_INTERVAL_MS = 10_000;

interface IgProfile {
  id: string;
  profileId: string;
  accessToken: string;
}
interface IgContainerStatus {
  id?: string;
  status_code: "IN_PROGRESS" | "FINISHED" | "ERROR" | "EXPIRED" | "PUBLISHED";
  status?: string;
}

const base = (profileId: string) =>
  `https://graph.instagram.com/${PUBLISH_GRAPH_VERSION}/${profileId}`;

const get = <T>(
  url: string,
  params: Record<string, string>
): Effect.Effect<T, ConnectionError> =>
  Effect.tryPromise({
    try: (signal) =>
      axios
        .get(url, { params, timeout: REQUEST_TIMEOUT, maxRedirects: 0, signal })
        .then((r) => r.data as T),
    catch: (e) => fromUnknownHttp(PROVIDER, e),
  });

// ── Profile ─────────────────────────────────────────────────────────────────

const getProfile = (
  socialProviderId: string
): Effect.Effect<IgProfile, ConnectionError, ConnectionStore> =>
  Effect.gen(function* () {
    const store = yield* ConnectionStore;
    const profile =
      yield* store.getSocialProviderWithDecryptedTokens(socialProviderId);
    if (
      !(profile?.accessToken && profile.profileId) ||
      profile._id !== socialProviderId ||
      profile.socialType !== "INSTAGRAM"
    ) {
      return yield* Effect.fail(profileNotFound(PROVIDER));
    }
    return {
      id: profile._id,
      profileId: profile.profileId,
      accessToken: profile.accessToken,
    };
  });

// ── Containers ───────────────────────────────────────────────────────────────

const createContainer = (profile: IgProfile, params: URLSearchParams) =>
  postContainer(PROVIDER, `${base(profile.profileId)}/media?${params}`);

function setMedia(
  params: URLSearchParams,
  media: InstagramMedia,
  carousel: boolean
) {
  if (media.mediaType === "IMAGE") {
    params.set("image_url", media.url);
    if (media.altText) {
      params.set("alt_text", media.altText);
    }
  } else {
    params.set("media_type", carousel ? "VIDEO" : "REELS");
    params.set("video_url", media.url);
  }
}

export function buildSingleContainerParams(
  media: InstagramMedia,
  accessToken: string,
  caption: string,
  providerSettings?: ProviderSetting
): URLSearchParams {
  if (
    providerSettings?.type === "INSTAGRAM" &&
    providerSettings.settings?.shareToStory
  ) {
    return new URLSearchParams({
      access_token: accessToken,
      media_type: "STORIES",
      [media.mediaType === "VIDEO" ? "video_url" : "image_url"]: media.url,
    });
  }
  const params = new URLSearchParams({ access_token: accessToken, caption });

  setMedia(params, media, false);
  if (media.mediaType === "VIDEO") {
    const settings =
      providerSettings?.type === "INSTAGRAM"
        ? providerSettings.settings
        : undefined;
    params.set("share_to_feed", String(settings?.shareToFeed ?? true));
    if (media.thumbnailBucketUrl?.startsWith("http")) {
      params.append("cover_url", media.thumbnailBucketUrl);
    } else if (
      media.thumbnailTimestamp !== undefined &&
      media.thumbnailTimestamp >= 0
    ) {
      params.append(
        "thumb_offset",
        Math.floor(media.thumbnailTimestamp * 1000).toString()
      );
    }
    if (settings?.trialReels) {
      params.append(
        "trial_params",
        JSON.stringify({
          graduation_strategy: settings.graduationStrategy || "MANUAL",
        })
      );
    }
  }

  return params;
}

const createChildren = (items: InstagramMedia[], profile: IgProfile) =>
  Effect.forEach(
    items,
    (item) => {
      const params = new URLSearchParams({
        access_token: profile.accessToken,
        is_carousel_item: "true",
      });
      setMedia(params, item, true);
      return createContainer(profile, params).pipe(
        Effect.map((child) => child.id)
      );
    },
    { concurrency: 4 }
  );

const saveProgress = (
  ctx: PublishContext,
  state: Record<string, unknown>,
  beforePublishTo?: string
) =>
  savePublishProgress(
    PROVIDER,
    ctx.persistProviderState,
    state,
    beforePublishTo
  );

type Processing = Exclude<
  InstagramCheckpoint,
  { stage: "instagram_published" }
>;
const waitForProcessing = (
  ctx: PublishContext,
  state: Processing,
  ids: string[],
  accessToken: string
) =>
  Effect.gen(function* () {
    for (let attempt = state.polls; attempt < pollLimit; attempt++) {
      const ready = yield* Effect.forEach(
        ids,
        (containerId) =>
          Effect.gen(function* () {
            const status = yield* get<IgContainerStatus>(base(containerId), {
              fields: "id,status_code,status",
              access_token: accessToken,
            });
            if (
              !status ||
              (status.id !== undefined && status.id !== containerId) ||
              status.status_code === "PUBLISHED"
            ) {
              return yield* ambiguousPublish(PROVIDER);
            }
            if (status.status_code === "FINISHED") {
              return true;
            }
            if (status.status_code === "IN_PROGRESS") {
              return false;
            }
            return yield* mediaProcessingError(
              PROVIDER,
              "Container processing failed"
            );
          }),
        { concurrency: 4 }
      );
      if (ready.every(Boolean)) {
        return;
      }
      if (attempt + 1 >= pollLimit) {
        return yield* mediaProcessingError(
          PROVIDER,
          "Container processing timed out"
        );
      }
      if (ctx.persistProviderState) {
        yield* saveProgress(ctx, { ...state, polls: attempt + 1 });
        return yield* new PublishContinuation({
          provider: PROVIDER,
          code: "PUBLISH_CONTINUATION",
          retryable: true,
          message: "Check Instagram container status",
          resumeAt: Date.now() + POLL_INTERVAL_MS,
        });
      }
      yield* Effect.sleep(Duration.millis(POLL_INTERVAL_MS));
    }
  });

const publishContainer = (
  containerId: string,
  profile: IgProfile
): Effect.Effect<{ id: string }, ConnectionError> => {
  const params = new URLSearchParams({
    creation_id: containerId,
    access_token: profile.accessToken,
  });
  return postContainer(
    PROVIDER,
    `${base(profile.profileId)}/media_publish?${params.toString()}`,
    true
  );
};

const getPermalink = (
  mediaId: string,
  accessToken: string
): Effect.Effect<string, ConnectionError> =>
  get<{ id?: string; permalink: string }>(base(mediaId), {
    fields: "id,permalink",
    access_token: accessToken,
  }).pipe(
    Effect.map((r) => (r?.id && r.id !== mediaId ? "" : (r?.permalink ?? "")))
  );

// ── Orchestration ────────────────────────────────────────────────────────────

const publishContent = (
  ctx: PublishContext,
  profile: IgProfile
): Effect.Effect<PostResult, ConnectionError> =>
  Effect.gen(function* () {
    const { content, providerState = {} } = ctx;
    if (
      content.socialProviderId !== profile.id ||
      (content.providerSettings &&
        (content.providerSettings.type !== "INSTAGRAM" ||
          content.providerSettings.socialProviderId !== profile.id))
    ) {
      return yield* profileNotFound(PROVIDER);
    }
    const identity = {
      postId: content.postId,
      profileId: profile.profileId,
      connectionId: profile.id,
    };
    const saved = instagramCheckpoint(providerState);
    if (
      Object.keys(providerState).length &&
      (!saved ||
        saved.postId !== identity.postId ||
        saved.profileId !== identity.profileId ||
        saved.connectionId !== identity.connectionId)
    ) {
      return yield* ambiguousPublish(PROVIDER);
    }
    const receipt = (
      platformPostId: string,
      platformPostUrl = ""
    ): PostResult => ({
      platformPostId,
      postId: content.postId,
      platformId: profile.id,
      platformPostUrl,
      postedAt: new Date(),
    });
    const withPermalink = (mediaId: string) =>
      getPermalink(mediaId, profile.accessToken).pipe(
        Effect.orElseSucceed(() => ""),
        Effect.map((url) => receipt(mediaId, url))
      );
    if (saved?.stage === "instagram_published") {
      return yield* withPermalink(saved.mediaId);
    }
    const firstContent = content.content[0];
    if (!firstContent || content.content.length !== 1) {
      return yield* Effect.fail(
        invalidMedia(PROVIDER, "Expected one Instagram post")
      );
    }

    const settings =
      content.providerSettings?.type === "INSTAGRAM"
        ? content.providerSettings.settings
        : undefined;
    const issue = instagramContentIssue(settings, content.content);
    if (issue) {
      return yield* Effect.fail(invalidMedia(PROVIDER, issue));
    }
    const { items, errors } = validateInstagram(firstContent);
    if (errors.length) {
      return yield* Effect.fail(invalidMedia(PROVIDER, errors.join(". ")));
    }
    if (settings?.shareToStory) {
      const account = yield* get<{ account_type: string }>(base("me"), {
        fields: "account_type",
        access_token: profile.accessToken,
      });
      if (account?.account_type !== "BUSINESS") {
        return yield* Effect.fail(
          invalidMedia(
            PROVIDER,
            "Story publishing requires an Instagram business account"
          )
        );
      }
    }
    let processing: Extract<Processing, { stage: "instagram_processing" }>;
    if (saved?.stage === "instagram_processing") {
      processing = saved;
    } else {
      let container: Container;
      if (items.length === 1) {
        if (saved) {
          return yield* ambiguousPublish(PROVIDER);
        }
        container = yield* createContainer(
          profile,
          buildSingleContainerParams(
            items[0],
            profile.accessToken,
            firstContent.text,
            content.providerSettings
          )
        );
      } else {
        const children = saved ?? {
          ...identity,
          stage: "instagram_children" as const,
          children: yield* createChildren(items, profile),
          polls: 0,
        };
        if (
          children.children.length !== items.length ||
          !instagramCheckpoint(children)
        ) {
          return yield* ambiguousPublish(PROVIDER);
        }
        if (!saved) {
          yield* saveProgress(ctx, children);
        }
        const videoIds = children.children.filter(
          (_, index) => items[index].mediaType === "VIDEO"
        );
        yield* waitForProcessing(ctx, children, videoIds, profile.accessToken);
        container = yield* createContainer(
          profile,
          new URLSearchParams({
            media_type: "CAROUSEL",
            children: children.children.join(","),
            caption: firstContent.text,
            access_token: profile.accessToken,
          })
        );
      }
      processing = {
        ...identity,
        stage: "instagram_processing",
        containerId: container.id,
        polls: 0,
      };
      if (!instagramCheckpoint(processing)) {
        return yield* ambiguousPublish(PROVIDER);
      }
      yield* saveProgress(ctx, processing);
    }
    yield* waitForProcessing(
      ctx,
      processing,
      [processing.containerId],
      profile.accessToken
    );
    // An interruption beyond this point may mean a public post already exists.
    yield* saveProgress(
      ctx,
      {
        ...identity,
        stage: "instagram_publishing",
        containerId: processing.containerId,
      },
      profile.profileId
    );
    const published = yield* publishContainer(processing.containerId, profile);
    const confirmed = {
      ...identity,
      stage: "instagram_published",
      mediaId: published.id,
    };
    if (!instagramCheckpoint(confirmed)) {
      return yield* ambiguousPublish(PROVIDER);
    }
    const persisted = yield* saveProgress(ctx, confirmed).pipe(Effect.result);
    // If the receipt write failed, immediately give the worker its confirmed
    // identity for the fenced executionOutcome write. Skip the optional lookup.
    if (persisted._tag === "Failure") {
      return receipt(published.id);
    }
    return yield* withPermalink(published.id);
  });

export const instagramPublisher: PlatformPublisher = {
  id: "INSTAGRAM",
  publish: (ctx: PublishContext) =>
    getProfile(ctx.socialProviderId).pipe(
      Effect.flatMap((profile) => publishContent(ctx, profile))
    ),
};
