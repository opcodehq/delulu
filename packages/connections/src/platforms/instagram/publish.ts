import { instagramStoryIssue } from "@delulu/core/publishing/instagram";
import type {
  ProviderSetting,
  SocialPublishInputType,
} from "@delulu/core/publishing/post";
import axios from "axios";
import { Duration, Effect } from "effect";
import {
  type ConnectionError,
  fromUnknownHttp,
  invalidMedia,
  mediaProcessingError,
  mediaProcessingTimeout,
  profileNotFound,
} from "../../errors";
import {
  type Container,
  postContainer,
  REQUEST_TIMEOUT,
} from "../../meta-container";
import { ConnectionStore } from "../../services/connection-store";
import type {
  PlatformPublisher,
  PostResult,
  PublishContext,
} from "../../types";
import { PROVIDER, PUBLISH_GRAPH_VERSION } from "./constants";
import { type InstagramMedia, validateInstagram } from "./rules";

const POLL_MAX_ATTEMPTS = 60; // 10 minutes at 10s intervals
const POLL_INTERVAL_MS = 10_000;

interface IgProfile {
  id: string;
  profileId: string;
  accessToken: string;
}
interface IgContainerStatus {
  status_code: "IN_PROGRESS" | "FINISHED" | "ERROR" | "EXPIRED";
  status?: string;
}

const base = (profileId: string) =>
  `https://graph.instagram.com/${PUBLISH_GRAPH_VERSION}/${profileId}`;

const get = <T>(
  url: string,
  params: Record<string, string>
): Effect.Effect<T, ConnectionError> =>
  Effect.tryPromise({
    try: () =>
      axios
        .get(url, { params, timeout: REQUEST_TIMEOUT })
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
    if (!(profile?.accessToken && profile.profileId)) {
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

const createCarouselContainer = (
  items: InstagramMedia[],
  profile: IgProfile,
  caption: string
): Effect.Effect<Container, ConnectionError> =>
  Effect.gen(function* () {
    const childIds = yield* Effect.forEach(
      items,
      (item) =>
        Effect.gen(function* () {
          const params = new URLSearchParams({
            access_token: profile.accessToken,
            is_carousel_item: "true",
          });
          setMedia(params, item, true);
          const child = yield* createContainer(profile, params);
          if (item.mediaType === "VIDEO") {
            yield* waitForProcessing(child.id, profile.accessToken);
          }
          return child.id;
        }),
      { concurrency: 4 }
    );

    const carouselParams = new URLSearchParams({
      media_type: "CAROUSEL",
      children: childIds.join(","),
      caption,
      access_token: profile.accessToken,
    });
    return yield* createContainer(profile, carouselParams);
  });

// ── Processing / publish ─────────────────────────────────────────────────────

const waitForProcessing = (
  containerId: string,
  accessToken: string,
  attempt = 0
): Effect.Effect<void, ConnectionError> =>
  Effect.gen(function* () {
    if (attempt >= POLL_MAX_ATTEMPTS) {
      return yield* Effect.fail(mediaProcessingTimeout(PROVIDER));
    }
    const status = yield* get<IgContainerStatus>(
      `https://graph.instagram.com/${PUBLISH_GRAPH_VERSION}/${containerId}`,
      { fields: "id,status_code,status", access_token: accessToken }
    );
    if (status.status_code === "FINISHED") {
      return;
    }
    if (status.status_code === "ERROR" || status.status_code === "EXPIRED") {
      return yield* Effect.fail(
        mediaProcessingError(PROVIDER, status.status ?? "unknown error")
      );
    }
    yield* Effect.sleep(Duration.millis(POLL_INTERVAL_MS));
    return yield* waitForProcessing(containerId, accessToken, attempt + 1);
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
  get<{ permalink: string }>(
    `https://graph.instagram.com/${PUBLISH_GRAPH_VERSION}/${mediaId}`,
    { fields: "id,permalink", access_token: accessToken }
  ).pipe(Effect.map((r) => r?.permalink ?? ""));

// ── Orchestration ────────────────────────────────────────────────────────────

const publishContent = (
  content: SocialPublishInputType,
  profile: IgProfile
): Effect.Effect<PostResult, ConnectionError> =>
  Effect.gen(function* () {
    const firstContent = content.content[0];
    if (!firstContent) {
      return yield* Effect.fail(
        invalidMedia(PROVIDER, "No content to publish")
      );
    }

    const settings =
      content.providerSettings?.type === "INSTAGRAM"
        ? content.providerSettings.settings
        : undefined;
    const issue = instagramStoryIssue(settings, content.content);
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
    const container = yield* items.length === 1
      ? createContainer(
          profile,
          buildSingleContainerParams(
            items[0],
            profile.accessToken,
            firstContent.text,
            content.providerSettings
          )
        )
      : createCarouselContainer(items, profile, firstContent.text);

    yield* waitForProcessing(container.id, profile.accessToken);
    const published = yield* publishContainer(container.id, profile);
    const permalink = yield* getPermalink(
      published.id,
      profile.accessToken
    ).pipe(Effect.option);

    return {
      platformPostId: published.id,
      postId: content.postId,
      platformId: profile.id,
      platformPostUrl: permalink._tag === "Some" ? permalink.value : "",
      postedAt: new Date(),
    } satisfies PostResult;
  });

export const instagramPublisher: PlatformPublisher = {
  id: "INSTAGRAM",
  publish: (ctx: PublishContext) =>
    getProfile(ctx.socialProviderId).pipe(
      Effect.flatMap((profile) => publishContent(ctx.content, profile))
    ),
};
