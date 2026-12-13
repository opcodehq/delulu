import {
  blueskyCheckpoint,
  blueskyPublication,
  validDid,
} from "./platforms/bluesky/checkpoint";
import {
  reelCheckpoint,
  storyCheckpoint,
} from "./platforms/facebook/checkpoint";
import { pendingPost } from "./platforms/google-business/checkpoint";
import { instagramCheckpoint } from "./platforms/instagram/checkpoint";
import {
  confirmedPin,
  pinterestCheckpoint,
} from "./platforms/pinterest/checkpoint";
import {
  confirmedSpotlight,
  spotlightCheckpoint,
} from "./platforms/snapchat/checkpoint";
import {
  type TikTokTargetInput,
  tikTokCheckpoint,
  tikTokPublication,
} from "./platforms/tiktok/checkpoint";
import {
  canResumeYouTube,
  confirmedYouTubePublication,
} from "./platforms/youtube/checkpoint";
import { recoverPublication } from "./post-receipt";
import type { PostResult, PublishableSocialType } from "./types";

export function canResumePublish(
  platform: PublishableSocialType,
  state: Record<string, unknown> | undefined,
  reason: "expired-lease" | "retryable-error",
  target?: TikTokTargetInput
): boolean {
  if (!state) {
    return false;
  }
  if (platform === "FACEBOOK") {
    return Boolean(reelCheckpoint(state) || storyCheckpoint(state));
  }
  if (platform === "GOOGLE_BUSINESS") {
    return Boolean(pendingPost(state));
  }
  if (platform === "BLUESKY") {
    return Boolean(blueskyCheckpoint(state));
  }
  if (platform === "INSTAGRAM") {
    return Boolean(instagramCheckpoint(state));
  }
  if (platform === "PINTEREST") {
    return Boolean(pinterestCheckpoint(state));
  }
  if (platform === "SNAPCHAT") {
    return Boolean(spotlightCheckpoint(state));
  }
  if (platform === "YOUTUBE") {
    return canResumeYouTube(state);
  }
  if (platform !== "TIKTOK") {
    return false;
  }
  const checkpoint = tikTokCheckpoint(state, target);
  if (!checkpoint || checkpoint.tiktokStatus === "SEND_TO_USER_INBOX") {
    return false;
  }
  // A reported transient rejection can start over. A crashed retry may
  // already have submitted a new create before saving its replacement ID.
  return (
    checkpoint.tiktokStatus !== "FAILED" ||
    (reason === "retryable-error" && checkpoint.tiktokFailReason === "internal")
  );
}

const decimalId = /^[1-9][0-9]*$/;
const isPostId = (id: unknown): id is string =>
  typeof id === "string" && decimalId.test(id);

// Only a complete receipt can bypass the publisher. An accepted segment
// prefix or a public post still awaiting its identity needs separate handling.
export function confirmedPublication(
  platform: string,
  settings: unknown,
  state: Record<string, unknown> | undefined,
  segmentCount: number,
  target?: {
    profileId: unknown;
    username: unknown;
    postId?: unknown;
    connectionId?: unknown;
    terminal?: boolean;
    googleBusinessAccount?: unknown;
    linkedinTargetType?: unknown;
  },
  execution?: PostResult
) {
  // The worker appends its result to the checkpoint. A bound TikTok
  // receipt must still agree with it before either can confirm delivery.
  if (execution) {
    if (!(state && "tiktokTarget" in state)) {
      return execution;
    }
    if (
      platform !== "TIKTOK" ||
      execution.postId !== target?.postId ||
      execution.platformId !== target?.connectionId
    ) {
      return;
    }
  }
  if (
    !(state && segmentCount && settings) ||
    typeof settings !== "object" ||
    !("platform" in settings) ||
    settings.platform !== platform ||
    !("values" in settings) ||
    !settings.values ||
    typeof settings.values !== "object" ||
    Array.isArray(settings.values)
  ) {
    return;
  }
  if (platform === "SNAPCHAT") {
    return segmentCount === 1
      ? confirmedSpotlight(state, settings.values, target)
      : undefined;
  }
  if (platform === "PINTEREST") {
    return segmentCount === 1
      ? confirmedPin(state, settings.values, target)
      : undefined;
  }
  if (platform === "INSTAGRAM") {
    // Keep the optional permalink lookup on ordinary resume. Once retries
    // end the bound media ID is enough to confirm the original publication.
    if (segmentCount !== 1 || !target?.terminal) {
      return;
    }
    const saved = instagramCheckpoint(state);
    if (
      saved?.stage === "instagram_published" &&
      saved.profileId === target.profileId &&
      saved.connectionId === target.connectionId &&
      saved.postId === target.postId
    ) {
      return { platformPostId: saved.mediaId, platformPostUrl: "" };
    }
    return;
  }
  if (
    platform === "FACEBOOK" ||
    platform === "LINKEDIN" ||
    platform === "FARCASTER" ||
    platform === "GOOGLE_BUSINESS"
  ) {
    return segmentCount === 1
      ? recoverPublication(platform, state, settings.values, target)
      : undefined;
  }
  if (platform === "YOUTUBE") {
    if (
      segmentCount !== 1 ||
      typeof target?.profileId !== "string" ||
      typeof target.postId !== "string" ||
      typeof target.connectionId !== "string"
    ) {
      return;
    }
    return confirmedYouTubePublication(
      state,
      {
        channelId: target.profileId,
        postId: target.postId,
        connectionId: target.connectionId,
      },
      target.terminal === true
    );
  }
  if (platform === "TIKTOK") {
    const { executionOutcome, ...progress } = state;
    if (executionOutcome && !execution) {
      return;
    }
    const checkpoint = tikTokCheckpoint(progress, {
      ...target,
      privacy:
        "privacy" in settings.values ? settings.values.privacy : undefined,
    });
    if (
      segmentCount !== 1 ||
      checkpoint?.tiktokStatus !== "PUBLISH_COMPLETE" ||
      !(
        checkpoint.tiktokPublicPostId ||
        ("privacy" in settings.values &&
          settings.values.privacy === "SELF_ONLY")
      )
    ) {
      return;
    }
    const publication = tikTokPublication(
      checkpoint.tiktokPublishId,
      checkpoint.tiktokPublicPostId,
      target?.username
    );
    if (execution && execution.platformPostId !== publication.platformPostId) {
      return;
    }
    return publication;
  }
  if (platform === "BLUESKY") {
    const profileId = target?.profileId;
    if (typeof profileId !== "string" || !validDid.test(profileId)) {
      return;
    }
    const receipts = blueskyCheckpoint(state, profileId);
    return receipts && receipts.length === segmentCount
      ? blueskyPublication(profileId, receipts[0])
      : undefined;
  }
  if (platform !== "THREADS" && platform !== "TWITTER") {
    return;
  }
  const format =
    "format" in settings.values ? settings.values.format : undefined;
  if (platform === "TWITTER" && format === "article") {
    return segmentCount === 1 &&
      isPostId(state.articleId) &&
      isPostId(state.articlePostId) &&
      state.publishedSegmentIds === undefined
      ? { platformPostId: state.articlePostId, platformPostUrl: "" }
      : undefined;
  }
  const ids = state.publishedSegmentIds;
  if (
    (format !== undefined && !(platform === "TWITTER" && format === "post")) ||
    state.articleId !== undefined ||
    state.articlePostId !== undefined ||
    !Array.isArray(ids) ||
    ids.length !== segmentCount ||
    !ids.every(isPostId) ||
    new Set(ids).size !== segmentCount
  ) {
    return;
  }
  return { platformPostId: ids[0] as string, platformPostUrl: "" };
}
