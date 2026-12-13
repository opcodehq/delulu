import { pinterestSettingsSchema } from "@delulu/core/publishing/pinterest";
import { z } from "zod";

const digits = z.string().regex(/^\d+$/);
const identity = z.string().regex(/^\S+$/);
export const maxPolls = 30;
const destination = {
  postId: identity,
  connectionId: identity,
  profileId: identity,
  boardId: digits,
  boardSectionId: digits.nullable(),
};
export const pinterestTarget = z.strictObject({
  ...destination,
  videoKey: z
    .string()
    .min(1)
    .refine((key) => !key.includes("://")),
});
export type PinterestTarget = z.infer<typeof pinterestTarget>;
export type PinterestTargetInput = { [K in keyof PinterestTarget]?: unknown };
const targetFields = pinterestTarget.keyof().options;
const upload = z.strictObject({
  pinterestMediaId: digits,
  pinterestTarget,
  pinterestPolls: z.number().int().min(0).lt(maxPolls),
});
export function pinterestCheckpoint(
  state: Record<string, unknown>,
  target?: PinterestTargetInput
) {
  // A create marker, final receipt or mixed state must never restart the upload.
  const saved = upload.safeParse(state).data;
  if (
    saved &&
    target &&
    targetFields.every((key) => saved.pinterestTarget[key] === target[key])
  ) {
    return saved;
  }
}

export const pinIdPattern = /^[1-9]\d*$/;
const published = z.strictObject({
  stage: z.literal("pinterest_published"),
  pinId: z.string().regex(pinIdPattern),
  ...destination,
  // Remove optionality when all receipts written before profile binding have settled.
  profileId: identity.optional(),
});
const creating = upload.extend({ pinterestCreating: z.literal(true) });
export function pinPublication(pinId: string) {
  return {
    platformPostId: pinId,
    platformPostUrl: `https://www.pinterest.com/pin/${pinId}/`,
  };
}
export function confirmedPin(
  state: Record<string, unknown>,
  values: unknown,
  target?: PinterestTargetInput,
  executionId?: string
) {
  // Saving the completed receipt can fail after Pinterest confirms creation.
  // In that case only a fenced worker result can complete the create marker.
  const marker = executionId ? creating.safeParse(state).data : undefined;
  const pin =
    marker && executionId
      ? { ...marker.pinterestTarget, pinId: executionId }
      : published.safeParse(state).data;
  if (
    !(pin && pinIdPattern.test(pin.pinId)) ||
    (executionId !== undefined && pin.pinId !== executionId) ||
    pin.postId !== target?.postId ||
    pin.connectionId !== target.connectionId ||
    (pin.profileId !== undefined && pin.profileId !== target.profileId)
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
