import { z } from "zod";
import { MAX_CAROUSEL_ITEMS } from "./constants";

export const pollLimit = 60;
const polls = z.number().int().min(0).lt(pollLimit);
const id = z.string().regex(/^[a-zA-Z0-9_-]+$/);
const identity = {
  postId: z.string().trim().min(1),
  profileId: z.string().trim().min(1),
  connectionId: z.string().trim().min(1),
};
const children = z
  .array(id)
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
    containerId: id,
    polls,
  }),
  z.strictObject({
    ...identity,
    stage: z.literal("instagram_published"),
    mediaId: id,
  }),
]);
export type InstagramCheckpoint = z.infer<typeof checkpoint>;
export function instagramCheckpoint(state: Record<string, unknown>) {
  // The in-flight publish marker deliberately has no automatic resume path.
  return checkpoint.safeParse(state).data;
}
