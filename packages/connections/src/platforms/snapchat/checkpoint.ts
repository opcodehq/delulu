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
