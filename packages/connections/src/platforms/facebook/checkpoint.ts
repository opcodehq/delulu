import { POLL_MAX_ATTEMPTS } from "./constants";

const digits = /^[1-9][0-9]*$/;
function pageCheckpoint(state: Record<string, unknown>, mediaId: unknown) {
  const { facebookPageId: pageId, facebookPolls: polls } = state;
  if (
    typeof pageId === "string" &&
    pageId.trim() &&
    typeof mediaId === "string" &&
    digits.test(mediaId) &&
    typeof polls === "number" &&
    Number.isInteger(polls) &&
    polls >= 0 &&
    polls < POLL_MAX_ATTEMPTS
  ) {
    return { pageId, mediaId, polls };
  }
}
export function reelCheckpoint(state: Record<string, unknown>) {
  if ("facebookStoryMediaId" in state || "facebookStoryType" in state) {
    return;
  }
  const saved = pageCheckpoint(state, state.facebookReelId);
  if (saved) {
    return { pageId: saved.pageId, videoId: saved.mediaId, polls: saved.polls };
  }
}
export function storyCheckpoint(state: Record<string, unknown>) {
  const kind = state.facebookStoryType;
  if ("facebookReelId" in state || !(kind === "photo" || kind === "video")) {
    return;
  }
  const saved = pageCheckpoint(state, state.facebookStoryMediaId);
  if (saved) {
    return { ...saved, kind };
  }
}
