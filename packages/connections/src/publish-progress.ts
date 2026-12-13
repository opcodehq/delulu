import { Effect } from "effect";
import { ambiguousPublish, profileNotFound } from "./errors";
import type { PublishContext } from "./types";

/** Only an impending public write requires a live profile. Keep confirmed receipts after disconnect. */
export function savePublishProgress(
  provider: string,
  persist: PublishContext["persistProviderState"],
  progress: Record<string, unknown>,
  beforePublishTo?: string
) {
  if (!persist) {
    return Effect.void;
  }
  return Effect.tryPromise({
    try: () =>
      beforePublishTo === undefined
        ? persist(progress)
        : persist(progress, { beforePublishTo }),
    catch: () => ambiguousPublish(provider),
  });
}

/** Use for writes that do not advance a checkpoint, such as individual upload chunks. */
export async function checkPublishAccess(
  ctx: PublishContext,
  provider: string,
  profileId: string
) {
  if (ctx.isPublishActive && !(await ctx.isPublishActive(profileId))) {
    throw profileNotFound(provider);
  }
}
