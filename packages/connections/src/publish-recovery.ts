import { isPendingPost } from "./platforms/google-business/checkpoint";
import { pinterestCheckpoint } from "./platforms/pinterest/checkpoint";
import { tikTokCheckpoint } from "./platforms/tiktok/checkpoint";
import type { PublishableSocialType } from "./types";

export function canResumePublish(
  platform: PublishableSocialType,
  state: Record<string, unknown> | undefined,
  reason: "expired-lease" | "retryable-error"
): boolean {
  if (!state) {
    return false;
  }
  if (platform === "GOOGLE_BUSINESS") {
    return isPendingPost(state);
  }
  if (platform === "PINTEREST") {
    return Boolean(pinterestCheckpoint(state));
  }
  if (platform === "YOUTUBE") {
    return (
      typeof state.youtubeUploadUrl === "string" &&
      state.youtubeUploadUrl.trim().length > 0
    );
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
