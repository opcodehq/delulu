import { GOOGLE_BUSINESS_TOPIC_TYPES } from "@delulu/core/publishing/google-business";
import { Option, Schema } from "effect";

export const MAX_STATUS_POLLS = 12;
export const LocalPostName = Schema.String.check(
  Schema.isPattern(
    /^accounts\/[A-Za-z0-9_-]+\/locations\/[A-Za-z0-9_-]+\/localPosts\/[A-Za-z0-9_-]+$/
  )
);

export const PendingPost = Schema.Struct({
  googleBusinessTarget: Schema.optional(
    Schema.Struct({
      postId: Schema.NonEmptyString,
      connectionId: Schema.NonEmptyString,
      topicType: Schema.Literals(GOOGLE_BUSINESS_TOPIC_TYPES),
    })
  ),
  googleBusinessPost: LocalPostName,
  googleBusinessPolls: Schema.Number.check(
    Schema.isInt(),
    Schema.isBetween({ minimum: 0, maximum: MAX_STATUS_POLLS - 1 })
  ),
});

const decodePending = Schema.decodeUnknownOption(PendingPost);
export interface GoogleBusinessTargetInput {
  postId?: unknown;
  connectionId?: unknown;
  profileId?: unknown;
  googleBusinessAccount?: unknown;
  topicType?: unknown;
  segmentCount?: unknown;
}

export function pendingPost(state: unknown, target: GoogleBusinessTargetInput) {
  const saved = Option.getOrUndefined(
    decodePending(state, { onExcessProperty: "error" })
  );
  if (
    !saved ||
    target.segmentCount !== 1 ||
    typeof target.googleBusinessAccount !== "string" ||
    typeof target.profileId !== "string" ||
    !saved.googleBusinessPost.startsWith(
      target.googleBusinessAccount + "/" + target.profileId + "/localPosts/"
    )
  ) {
    return;
  }
  // Older workers stored only the provider name and poll count. They can
  // still read the exact remote resource, never issue a replacement create.
  const owner = saved.googleBusinessTarget;
  if (
    owner &&
    (owner.postId !== target.postId ||
      owner.connectionId !== target.connectionId ||
      owner.topicType !== target.topicType)
  ) {
    return;
  }
  return saved;
}
