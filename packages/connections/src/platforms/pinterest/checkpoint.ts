import { pinterestSettingsSchema } from "@delulu/core/publishing/pinterest";
import { z } from "zod";

const digits = z.string().regex(/^\d+$/);
const identity = z.string().regex(/^\S+$/);
export const maxPolls = 30;
const upload = z.strictObject({
  pinterestMediaId: digits,
  pinterestBoardId: digits,
  pinterestConnectionId: identity,
  pinterestPolls: z.number().int().min(0).lt(maxPolls),
});
export function pinterestCheckpoint(state: Record<string, unknown>) {
  // A create marker, final receipt or mixed state must never restart the upload.
  const saved = upload.safeParse(state).data;
  if (saved) {
    return {
      mediaId: saved.pinterestMediaId,
      boardId: saved.pinterestBoardId,
      connectionId: saved.pinterestConnectionId,
      polls: saved.pinterestPolls,
    };
  }
}

export const pinIdPattern = /^[1-9]\d*$/;
const published = z.strictObject({
  stage: z.literal("pinterest_published"),
  pinId: z.string().regex(pinIdPattern),
  postId: identity,
  connectionId: identity,
  boardId: digits,
  boardSectionId: digits.nullable(),
});
export function pinPublication(pinId: string) {
  return {
    platformPostId: pinId,
    platformPostUrl: `https://www.pinterest.com/pin/${pinId}/`,
  };
}
export function confirmedPin(
  state: Record<string, unknown>,
  values: unknown,
  target?: { postId?: unknown; connectionId?: unknown }
) {
  const pin = published.safeParse(state).data;
  if (
    !pin ||
    pin.postId !== target?.postId ||
    pin.connectionId !== target.connectionId
  ) {
    return;
  }
  const settings = pinterestSettingsSchema.safeParse(values).data;
  if (
    settings?.boardId === pin.boardId &&
    (settings.boardSectionId || null) === pin.boardSectionId
  ) {
    return pinPublication(pin.pinId);
  }
}
