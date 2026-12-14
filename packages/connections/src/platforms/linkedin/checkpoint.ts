import { linkedInAudiences } from "@delulu/core/publishing/linkedin";
import { z } from "zod";
import type { ThreadTarget } from "../../thread-checkpoint";

export const videoUrn = z.string().regex(/^urn:li:video:[A-Za-z0-9_-]+$/);
const id = z.string().regex(/^\S+$/);
const key = z
  .string()
  .min(1)
  .refine((value) => !value.includes("://"));
const processing = z.strictObject({
  stage: z.literal("linkedin_processing"),
  postId: id,
  connectionId: id,
  profileId: id,
  organization: z.boolean(),
  visibility: z.enum(linkedInAudiences),
  disableResharing: z.boolean().optional(),
  videoKey: key,
  coverKey: key.nullable(),
  video: videoUrn,
});

export const linkedInCreate = processing.extend({
  stage: z.literal("linkedin_creating"),
});

export function linkedInUpload(
  state: Record<string, unknown> | undefined,
  target?: ThreadTarget
) {
  const saved = processing.safeParse(state).data;
  if (
    saved &&
    target?.segmentCount === 1 &&
    saved.postId === target.postId &&
    saved.connectionId === target.connectionId &&
    saved.profileId === target.profileId
  ) {
    return saved;
  }
}
