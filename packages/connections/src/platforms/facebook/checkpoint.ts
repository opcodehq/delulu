import { POLL_MAX_ATTEMPTS } from "./constants";

const reelId = /^[0-9]+$/;

export function reelCheckpoint(state: Record<string, unknown>) {
  const {
    facebookPageId: pageId,
    facebookReelId: videoId,
    facebookPolls: polls,
  } = state;
  if (
    typeof pageId === "string" &&
    pageId.trim() &&
    typeof videoId === "string" &&
    reelId.test(videoId) &&
    typeof polls === "number" &&
    Number.isInteger(polls) &&
    polls >= 0 &&
    polls < POLL_MAX_ATTEMPTS
  ) {
    return { pageId, videoId, polls };
  }
}
