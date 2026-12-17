import { z } from "zod";
import { POLL_MAX_ATTEMPTS } from "./constants";

export const facebookMediaId = /^[1-9][0-9]*$/;
const postId = /^(?:[a-zA-Z0-9]+_)?[1-9][0-9]*$/;
export function pagePostId(pageId: string, value: unknown): value is string {
  return (
    typeof value === "string" &&
    postId.test(value) &&
    (!value.includes("_") || value.startsWith(pageId + "_"))
  );
}
const poll = {
  facebookPageId: z.string().regex(/^\S+$/),
  facebookPolls: z.number().int().min(0).lt(POLL_MAX_ATTEMPTS),
};
const reel = z.strictObject({
  ...poll,
  facebookReelId: z.string().regex(facebookMediaId),
});
const story = z.strictObject({
  ...poll,
  facebookStoryMediaId: z.string().regex(facebookMediaId),
  facebookStoryType: z.enum(["photo", "video"]),
});

export function reelCheckpoint(state: Record<string, unknown>) {
  const saved = reel.safeParse(state).data;
  if (saved) {
    return {
      pageId: saved.facebookPageId,
      videoId: saved.facebookReelId,
      polls: saved.facebookPolls,
    };
  }
}
export function storyCheckpoint(state: Record<string, unknown>) {
  const saved = story.safeParse(state).data;
  if (saved) {
    return {
      pageId: saved.facebookPageId,
      mediaId: saved.facebookStoryMediaId,
      kind: saved.facebookStoryType,
      polls: saved.facebookPolls,
    };
  }
}
