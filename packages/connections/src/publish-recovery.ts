import { canResumeBluesky } from "./platforms/bluesky/checkpoint";
import {
  reelCheckpoint,
  storyCheckpoint,
} from "./platforms/facebook/checkpoint";
import { isPendingPost } from "./platforms/google-business/checkpoint";
import { instagramCheckpoint } from "./platforms/instagram/checkpoint";
import { pinterestCheckpoint } from "./platforms/pinterest/checkpoint";
import { spotlightCheckpoint } from "./platforms/snapchat/checkpoint";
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
    return canResumeBluesky(state);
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
