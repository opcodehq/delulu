import {
  blueskyCheckpoint,
  blueskyPublication,
  validDid,
} from "./platforms/bluesky/checkpoint";
import {
  reelCheckpoint,
  storyCheckpoint,
} from "./platforms/facebook/checkpoint";
import { isPendingPost } from "./platforms/google-business/checkpoint";
import { instagramCheckpoint } from "./platforms/instagram/checkpoint";
import { pinterestCheckpoint } from "./platforms/pinterest/checkpoint";
import { tikTokCheckpoint } from "./platforms/tiktok/checkpoint";
import { canResumeYouTube } from "./platforms/youtube/checkpoint";
import type { PublishableSocialType } from "./types";

export function canResumePublish(
  platform: PublishableSocialType,
  state: Record<string, unknown> | undefined,
  reason: "expired-lease" | "retryable-error"
): boolean {
  if (!state) {
    return false;
  }
  if (platform === "FACEBOOK") {
    return Boolean(reelCheckpoint(state) || storyCheckpoint(state));
  }
  if (platform === "GOOGLE_BUSINESS") {
    return isPendingPost(state);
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
  if (platform === "YOUTUBE") {
    return canResumeYouTube(state);
  }
  if (platform !== "TIKTOK") {
    return false;
  }
  const checkpoint = tikTokCheckpoint(state);
  if (!checkpoint || checkpoint.status === "SEND_TO_USER_INBOX") {
    return false;
  }
  // A reported transient rejection can start over. A crashed retry may
  // already have submitted a new create before saving its replacement ID.
  return (
    checkpoint.status !== "FAILED" ||
    (reason === "retryable-error" && checkpoint.reason === "internal")
  );
}

const decimalId = /^[1-9][0-9]*$/;
const isPostId = (id: unknown): id is string =>
  typeof id === "string" && decimalId.test(id);

// A segment prefix cannot prove whether the next create went through. Only
// the full ordered set, or an Article's published post ID, closes the target.
export function confirmedThreadPublication(
  platform: string,
  settings: unknown,
  state: Record<string, unknown> | undefined,
  segmentCount: number,
  profileId?: unknown
) {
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
  if (platform === "BLUESKY") {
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
