import { Schema } from "effect";
import { MediaId, PostId, PostRevisionId, PostTargetId } from "../kernel/ids";
import { domainErrorFields } from "./shared";

export const PostCompletion = Schema.Struct({
  _tag: Schema.Literal("DeliverPostCompletion"),
  postId: PostId,
  revisionId: PostRevisionId,
  status: Schema.Literals(["published", "partially_failed", "failed"]),
  published: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  failed: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  occurredAt: Schema.String,
});
export type PostCompletion = typeof PostCompletion.Type;

export const AnalyticsCompletion = Schema.Struct({
  _tag: Schema.Literal("DeliverAnalyticsCompletion"),
  connectionId: Schema.String,
  revision: Schema.String,
  windowDays: Schema.Int,
  since: Schema.String,
  until: Schema.String,
  occurredAt: Schema.String,
});
export type AnalyticsCompletion = typeof AnalyticsCompletion.Type;

export const JobPayload = Schema.Union([
  AnalyticsCompletion,
  PostCompletion,
  Schema.Struct({
    _tag: Schema.Literal("RecoverMediaUpload"),
    mediaId: MediaId,
  }),
  Schema.Struct({
    _tag: Schema.Literal("AccountLifecycleDeadline"),
    billingAccountId: Schema.String,
  }),
  Schema.Struct({
    _tag: Schema.Literal("ReconcileBillingAccount"),
    billingAccountId: Schema.String,
  }),
  Schema.Struct({
    _tag: Schema.Literal("PublishArticle"),
    publicationId: Schema.String,
  }),
  Schema.Struct({
    _tag: Schema.Literal("PublishChannelMessage"),
    deliveryId: Schema.String,
  }),
  Schema.Struct({
    _tag: Schema.Literal("DeliverMessage"),
    messageId: Schema.String,
  }),
  Schema.Struct({
    _tag: Schema.Literal("BillingReconcile"),
    ownerId: Schema.String,
  }),
  Schema.Struct({
    _tag: Schema.Literal("ExpireReservation"),
    reservationId: Schema.String,
  }),
  Schema.Struct({
    _tag: Schema.Literal("CancellationDeadline"),
    requestId: Schema.String,
  }),
  Schema.Struct({
    _tag: Schema.Literal("LifecycleDeadline"),
    ownerId: Schema.String,
  }),
  Schema.Struct({
    _tag: Schema.Literal("RepairAutomation"),
    profileId: Schema.String,
    mediaId: Schema.String,
  }),
  Schema.Struct({
    _tag: Schema.Literal("PublishTarget"),
    targetId: PostTargetId,
    // Optional until alarms created before revision pinning have drained.
    revisionId: Schema.optional(PostRevisionId),
  }),
  Schema.Struct({
    _tag: Schema.Literal("DeleteMediaObject"),
    mediaId: MediaId,
  }),
  Schema.Struct({ _tag: Schema.Literal("ReclaimMedia"), mediaId: MediaId }),
  Schema.Struct({ _tag: Schema.Literal("SweepPendingMedia") }),
  Schema.Struct({
    _tag: Schema.Literal("MirrorClerkMembership"),
    organizationId: Schema.String,
    externalUserId: Schema.String,
    action: Schema.Literals(["update", "remove"]),
    role: Schema.optional(Schema.String),
  }),
]);
export type JobPayload = typeof JobPayload.Type;

export class JobError extends Schema.TaggedError<JobError>()(
  "JobError",
  domainErrorFields
) {}
