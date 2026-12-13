import { Effect } from "effect";
import { z } from "zod";
import {
  ambiguousPublish,
  type ConnectionError,
  isDefinitePublishFailure,
} from "./errors";
import { publishSegments } from "./segment-checkpoints";
import type { PublishContext } from "./types";

const id = z.string().regex(/^\S+$/);
const decimal = /^[1-9][0-9]*$/;
export const isPostId = (value: unknown): value is string =>
  typeof value === "string" && decimal.test(value);
const binding = z.strictObject({
  platform: z.enum(["TWITTER", "THREADS"]),
  postId: id,
  connectionId: id,
  profileId: id,
  segmentCount: z.number().int().positive(),
});
type Binding = z.infer<typeof binding>;
export type ThreadTarget = {
  [K in Exclude<keyof Binding, "platform">]?: unknown;
};
const receipts = z.strictObject({
  threadTarget: binding.optional(),
  publishedSegmentIds: z.array(z.string().regex(decimal)).nonempty(),
});

// An in-flight marker is deliberately outside the accepted schema. Legacy
// prefixes can be used on a definite retry, never to reclaim an expired lease.
export function threadCheckpoint(
  platform: Binding["platform"],
  state: Record<string, unknown>,
  target: ThreadTarget
) {
  const saved = receipts.safeParse(state).data;
  if (!saved) {
    return;
  }
  const { publishedSegmentIds: ids, threadTarget: owner } = saved;
  if (
    new Set(ids).size !== ids.length ||
    typeof target.segmentCount !== "number" ||
    ids.length > target.segmentCount
  ) {
    return;
  }
  if (
    "threadTarget" in state &&
    (!owner ||
      owner.platform !== platform ||
      owner.postId !== target.postId ||
      owner.connectionId !== target.connectionId ||
      owner.profileId !== target.profileId ||
      owner.segmentCount !== target.segmentCount)
  ) {
    return;
  }
  return saved;
}

/** Only an impending public write requires a live profile. Keep confirmed receipts after disconnect. */
export function saveThreadProgress(
  provider: string,
  persist: NonNullable<PublishContext["persistProviderState"]>,
  progress: Record<string, unknown>,
  beforePublishTo?: string
) {
  return Effect.tryPromise({
    try: () =>
      beforePublishTo === undefined
        ? persist(progress)
        : persist(progress, { beforePublishTo }),
    catch: () => ambiguousPublish(provider),
  });
}

export function publishThread<Segment>(input: {
  provider: string;
  target: Omit<Binding, "segmentCount">;
  segments: readonly Segment[];
  state?: PublishContext["providerState"];
  persist?: PublishContext["persistProviderState"];
  validatePending?: (segment: Segment) => ConnectionError | undefined;
  publish: (
    segment: Segment,
    parent: string | undefined,
    beforeCreate: Effect.Effect<void, ConnectionError>
  ) => Effect.Effect<string, ConnectionError>;
}) {
  return Effect.gen(function* () {
    const { provider, segments, state, persist } = input;
    const threadTarget = binding.safeParse({
      ...input.target,
      segmentCount: segments.length,
    }).data;
    if (!threadTarget) {
      return yield* ambiguousPublish(provider);
    }
    const saved =
      state && threadCheckpoint(threadTarget.platform, state, threadTarget);
    if (!saved && state && Object.keys(state).length) {
      return yield* ambiguousPublish(provider);
    }
    // Check the entire remaining sequence before the first public write.
    if (input.validatePending) {
      for (const segment of segments.slice(
        saved?.publishedSegmentIds.length ?? 0
      )) {
        const issue = input.validatePending(segment);
        if (issue) {
          return yield* issue;
        }
      }
    }
    return yield* publishSegments({
      provider,
      segments,
      stored: saved?.publishedSegmentIds,
      isReceipt: isPostId,
      persist: persist
        ? (publishedSegmentIds) =>
            persist({ threadTarget, publishedSegmentIds })
        : undefined,
      publish: (segment, previous) =>
        Effect.gen(function* () {
          // Guard the public write only. Uploading attachments and preparing
          // containers cannot publish the reply.
          let marked = false;
          const prefix = { threadTarget, publishedSegmentIds: [...previous] };
          const beforeCreate = persist
            ? Effect.gen(function* () {
                yield* saveThreadProgress(
                  provider,
                  persist,
                  { ...prefix, creatingSegment: true },
                  threadTarget.profileId
                );
                marked = true;
              })
            : Effect.void;
          const result = yield* input
            .publish(segment, previous.at(-1), beforeCreate)
            .pipe(Effect.result);
          if (result._tag === "Failure") {
            if (persist && marked && isDefinitePublishFailure(result.failure)) {
              yield* saveThreadProgress(
                provider,
                persist,
                previous.length ? prefix : {}
              );
            }
            return yield* result.failure;
          }
          if (!isPostId(result.success) || previous.includes(result.success)) {
            return yield* ambiguousPublish(provider);
          }
          return result.success;
        }),
    });
  });
}
