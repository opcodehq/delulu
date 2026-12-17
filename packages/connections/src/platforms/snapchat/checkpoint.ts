import { spotlightLocale } from "@delulu/core/publishing/snapchat";
import { z } from "zod";

// Local recovery window. Never reuse an old container indefinitely.
const maxAge = 60 * 60 * 1000;
const ready = z
  .object({
    snapchatReady: z
      .object({
        profileId: z.string().uuid(),
        mediaId: z.string().uuid(),
        fingerprint: z.string().regex(/^[0-9a-f]{64}$/),
        finalizedAt: z.number().int().positive(),
      })
      .strict(),
  })
  .strict();

export function spotlightCheckpoint(state: Record<string, unknown>) {
  const parsed = ready.safeParse(state);
  if (!parsed.success) {
    return;
  }
  const checkpoint = parsed.data.snapchatReady;
  const age = Date.now() - checkpoint.finalizedAt;
  if (age >= 0 && age < maxAge) {
    return checkpoint;
  }
}

export const spotlightId = z.string().regex(/^[A-Za-z0-9_-]+$/);
const owner = {
  profileId: z.string().uuid(),
  connectionId: z.string().min(1),
  postId: z.string().min(1),
  locale: z.string().regex(spotlightLocale),
};
const attempted = z.strictObject({
  snapchatAttempt: z.strictObject({ ...owner, mediaId: z.string().uuid() }),
});
const published = z.strictObject({
  stage: z.literal("spotlight_published"),
  ...owner,
  spotlightId,
});
export function spotlightPublication(id: string) {
  return {
    platformPostId: id,
    platformPostUrl: "https://www.snapchat.com/spotlight/" + id,
  };
}

export function confirmedSpotlight(
  state: Record<string, unknown>,
  values: object,
  target?: { postId?: unknown; profileId: unknown; connectionId?: unknown },
  executionId?: string
) {
  const attempt = executionId
    ? attempted.safeParse(state).data?.snapchatAttempt
    : undefined;
  const saved =
    attempt && executionId && spotlightId.safeParse(executionId).success
      ? { ...attempt, spotlightId: executionId }
      : published.safeParse(state).data;
  const locale = "locale" in values ? values.locale : "en_US";
  if (
    saved &&
    (executionId === undefined || executionId === saved.spotlightId) &&
    saved.profileId === target?.profileId &&
    saved.connectionId === target.connectionId &&
    saved.postId === target.postId &&
    saved.locale === locale
  ) {
    return spotlightPublication(saved.spotlightId);
  }
}
