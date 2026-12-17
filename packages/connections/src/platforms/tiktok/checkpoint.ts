import { tikTokPrivacyLevels } from "@delulu/core/publishing/post";
import { z } from "zod";

const id = z.string().regex(/^\S+$/);
export const isTikTokPublishId = (value: unknown): value is string =>
  id.safeParse(value).success;
const digits = /^[1-9][0-9]*$/;
export const isTikTokPostId = (value: unknown): value is string =>
  typeof value === "string" && digits.test(value);

export const tikTokTarget = z.strictObject({
  postId: id,
  connectionId: id,
  profileId: id,
  privacy: z.nativeEnum(tikTokPrivacyLevels),
});
export type TikTokTargetInput = {
  [K in keyof z.infer<typeof tikTokTarget>]?: unknown;
};
// Drop legacy decoding once all operations started before target binding have settled.
const common = { tiktokPublishId: id, tiktokTarget: tikTokTarget.optional() };
const progress = z.discriminatedUnion("tiktokStatus", [
  z.strictObject({ ...common, tiktokStatus: z.literal("INITIATED") }),
  z.strictObject({ ...common, tiktokStatus: z.literal("SEND_TO_USER_INBOX") }),
  z.strictObject({
    ...common,
    tiktokStatus: z.literal("FAILED"),
    tiktokFailReason: z.string().min(1).optional(),
  }),
  z.strictObject({
    ...common,
    tiktokStatus: z.literal("PUBLISH_COMPLETE"),
    tiktokPublicPostId: z.string().regex(digits).optional(),
  }),
]);

export function tikTokCheckpoint(
  state: Record<string, unknown>,
  target?: TikTokTargetInput
) {
  const saved = progress.safeParse(state).data;
  if (!saved) {
    return;
  }
  const bound = saved.tiktokTarget;
  if (
    "tiktokTarget" in state &&
    (!(bound && target) ||
      bound.postId !== target.postId ||
      bound.connectionId !== target.connectionId ||
      bound.profileId !== target.profileId ||
      bound.privacy !== target.privacy)
  ) {
    return;
  }
  return saved;
}

export const tikTokHandoffInstructions =
  "TikTok delivered the content to the creator's inbox instead of publishing it. Finish or discard it in the TikTok app.";

export function tikTokHandoff(
  state: Record<string, unknown> | undefined,
  target: TikTokTargetInput
) {
  if (
    state &&
    tikTokCheckpoint(state, target)?.tiktokStatus === "SEND_TO_USER_INBOX"
  ) {
    return tikTokHandoffInstructions;
  }
}

const usernamePattern = /^[a-zA-Z0-9._]+$/;

export function tikTokPublication(
  publishId: string,
  publicPostId: string | null | undefined,
  username: unknown
) {
  return {
    platformPostId: publicPostId ?? publishId,
    platformPostUrl:
      publicPostId &&
      typeof username === "string" &&
      usernamePattern.test(username)
        ? `https://www.tiktok.com/@${username}/video/${publicPostId}`
        : "",
  };
}
