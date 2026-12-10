import { Schema } from "effect";
import { Model } from "effect/schema";
import { MemberId, PostId, PostRevisionId } from "../kernel/ids";
import { PostContent } from "./post-group";
import { PlatformSettings } from "./post-target";
import { JsonColumn } from "./shared";

export const PostRevisionTarget = Schema.Struct({
  connectionId: Schema.String,
  groupId: Schema.String,
  settings: PlatformSettings,
  scheduledAt: Schema.NullOr(Schema.String),
});

/** A complete authored graph and destination plan, frozen at one draft version. */
export class PostRevision extends Model.Class<PostRevision>("PostRevision")({
  id: PostRevisionId,
  postId: PostId,
  revisionNumber: Schema.Number,
  schemaVersion: Schema.Literal(1),
  content: JsonColumn(PostContent),
  targetPlan: JsonColumn(Schema.NullOr(Schema.Array(PostRevisionTarget))),
  createdByMemberId: MemberId,
  createdAt: Schema.DateTimeUtcFromDate,
}) {}

/**
 * Only a plan with no external effect or checkpoint can be replaced: either it
 * never ran, or every attempt ended in a definite failure that created nothing.
 */
export const canReplacePublicationTarget = (target: {
  readonly status: string;
  readonly attempts: number;
  readonly retrySafe?: boolean;
  readonly providerState: Record<string, unknown>;
  readonly platformPostId?: string | null;
  readonly postedAt?: Date | null;
}): boolean =>
  (target.status === "pending" || target.status === "failed") &&
  target.platformPostId == null &&
  target.postedAt == null &&
  (target.attempts === 0 || target.retrySafe === true) &&
  Object.keys(target.providerState).length === 0;
