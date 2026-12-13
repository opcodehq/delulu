import { z } from "zod";
import { MAX_CAROUSEL_ITEMS } from "./constants";

export const pollLimit = 60;
const polls = z.number().int().min(0).lt(pollLimit);
export const instagramId = z.string().regex(/^[a-zA-Z0-9_-]+$/);
const identity = {
  postId: z.string().trim().min(1),
  profileId: z.string().trim().min(1),
  connectionId: z.string().trim().min(1),
};
const children = z
  .array(instagramId)
  .min(2)
  .max(MAX_CAROUSEL_ITEMS)
  .refine((ids) => new Set(ids).size === ids.length);
const checkpoint = z.discriminatedUnion("stage", [
  z.strictObject({
    ...identity,
    stage: z.literal("instagram_children"),
    children,
    polls,
  }),
  z.strictObject({
    ...identity,
    stage: z.literal("instagram_processing"),
    containerId: instagramId,
    polls,
  }),
  z.strictObject({
    ...identity,
    stage: z.literal("instagram_published"),
    mediaId: instagramId,
  }),
]);
export type InstagramCheckpoint = z.infer<typeof checkpoint>;
export function instagramCheckpoint(state: Record<string, unknown>) {
  // The in-flight publish marker deliberately has no automatic resume path.
  return checkpoint.safeParse(state).data;
}

// A submission marker alone is never a receipt. Only a confirmed worker result
// can supply the missing ID if saving the provider receipt failed.
const submitting = z.strictObject({
  ...identity,
  stage: z.literal("instagram_publishing"),
  containerId: instagramId,
});
export function instagramReceipt(
  state: Record<string, unknown>,
  executionId?: string
) {
  const pending = submitting.safeParse(state).data;
  if (pending && executionId && instagramId.safeParse(executionId).success) {
    return { ...pending, mediaId: executionId };
  }
  const saved = instagramCheckpoint(state);
  return saved?.stage === "instagram_published" &&
    (executionId === undefined || saved.mediaId === executionId)
    ? saved
    : undefined;
}
