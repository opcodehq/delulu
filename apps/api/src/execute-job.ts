import { MediaId, rollupPostStatus } from "@delulu/core";
import {
  ArticleService,
  AutomationService,
  BillingReconciliation,
  CancellationService,
  ChannelMessageService,
  ClerkAdminService,
  type DurableJob,
  JobService,
  LifecycleService,
  lockBillingAccount,
  lockRecordedBillingAccount,
  MediaService,
  MessagingService,
  QuotaGuard,
  R2Service,
  refreshAccountStorageUsage,
} from "@delulu/services";
import { Effect, type Layer, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { publishTarget } from "../../../packages/worker/publish-target";
import type { AppServices } from "./app";

/** Execute one DO-owned job. No Postgres queue, leases or transport dispatch. */
export const executeJob = (
  job: DurableJob,
  layer: Layer.Layer<AppServices>
): Promise<number | null> =>
  Effect.gen(function* () {
    const jobs = yield* JobService;
    const r2 = yield* R2Service;
    const sql = yield* SqlClient.SqlClient;
    const clerk = yield* ClerkAdminService;
    switch (job.payload._tag) {
      case "RecoverMediaUpload":
        return yield* (yield* MediaService).cleanupUpload(
          job.workspaceId,
          job.payload.mediaId
        );
      case "PublishArticle":
        return yield* (yield* ArticleService).executePublication(
          job.workspaceId,
          job.payload.publicationId
        );
      case "PublishChannelMessage":
        return yield* (yield* ChannelMessageService).executeDelivery(
          job.workspaceId,
          job.payload.deliveryId
        );
      case "PublishTarget": {
        return yield* Effect.promise(() => publishTarget(job, layer));
      }

      case "DeleteMediaObject": {
        const mediaId = job.payload.mediaId;
        const rows = yield* sql<
          Record<string, unknown>
        >`SELECT m.bucket_key, m.upload_bucket_key, m.storage_reservation_id, m.size_bytes,
              w.billing_account_id FROM media m JOIN workspaces w ON w.id = m.workspace_id
              WHERE m.id = ${mediaId} AND m.workspace_id = ${job.workspaceId} AND m.deleted_at IS NOT NULL`;
        const row = rows[0];
        if (row) {
          if (row.uploadBucketKey) {
            yield* r2.retireUpload(String(row.bucketKey));
            yield* r2.retireUpload(String(row.uploadBucketKey));
          } else {
            yield* r2.remove(String(row.bucketKey));
          }
          yield* sql.withTransaction(
            Effect.gen(function* () {
              yield* lockBillingAccount({
                accountId: String(row.billingAccountId),
              });
              yield* (yield* QuotaGuard).releaseUpload(
                row.storageReservationId === null
                  ? null
                  : String(row.storageReservationId)
              );
              yield* sql`UPDATE media SET storage_charge_released_at = COALESCE(storage_charge_released_at, now()) WHERE id = ${mediaId} AND deleted_at IS NOT NULL`;
              yield* refreshAccountStorageUsage(String(row.billingAccountId));
            })
          );
        }

        return;
      }
      case "ReclaimMedia": {
        const mediaId = job.payload.mediaId;
        return yield* sql.withTransaction(
          Effect.gen(function* () {
            // Reclaiming must still settle storage after the workspace was deleted.
            yield* lockRecordedBillingAccount(job.workspaceId);
            const referenced = yield* sql<{ exists: boolean }>`SELECT EXISTS(
              SELECT 1 FROM posts p JOIN post_revisions r ON r.post_id = p.id
              WHERE p.workspace_id = ${job.workspaceId} AND p.deleted_at IS NULL
                AND ((r.id = p.draft_revision_id AND (p.draft_revision_id <> p.selected_revision_id
                    OR p.status IN ('draft','pending_review','changes_requested','scheduled','publishing')))
                  OR (r.id = p.selected_revision_id AND EXISTS (
                    SELECT 1 FROM post_targets t WHERE t.post_id = p.id
                      AND t.revision_id = r.id AND t.superseded_at IS NULL
                      AND t.status IN ('pending', 'publishing', 'failed'))))
                AND r.content::text LIKE ${`%${mediaId}%`}
            ) OR EXISTS (
              SELECT 1 FROM articles a JOIN article_revisions r ON r.article_id = a.id
              WHERE a.workspace_id = ${job.workspaceId} AND r.content::text LIKE ${`%${mediaId}%`}
            ) OR EXISTS (
              SELECT 1 FROM channel_messages m JOIN channel_message_revisions r ON r.message_id = m.id
              WHERE m.workspace_id = ${job.workspaceId}
                AND (r.id = m.draft_revision_id OR EXISTS (
                  SELECT 1 FROM channel_message_deliveries d
                  WHERE d.message_id = m.id AND d.revision_id = r.id
                    AND d.status IN ('queued','running','unknown','failed')))
                AND r.content->'media' @> ${JSON.stringify([{ id: mediaId }])}::jsonb
            ) AS exists`;
            if (referenced[0]?.exists) {
              return Date.now() + 24 * 60 * 60 * 1000;
            }
            yield* sql.withTransaction(
              Effect.gen(function* () {
                yield* sql`UPDATE media SET deleted_at = now()
                    WHERE id = ${mediaId} AND workspace_id = ${job.workspaceId} AND deleted_at IS NULL`;
                yield* jobs.enqueue({
                  workspaceId: job.workspaceId,
                  payload: {
                    _tag: "DeleteMediaObject",
                    mediaId,
                  },
                  runAt: new Date(),
                  idempotencyKey: `delete-media:${mediaId}`,
                });
              })
            );
            return;
          })
        );
      }
      case "SweepPendingMedia": {
        yield* sql.withTransaction(
          Effect.gen(function* () {
            yield* lockRecordedBillingAccount(job.workspaceId);
            const stale = yield* sql<{
              id: string;
            }>`UPDATE media SET deleted_at = now(), status = 'failed'
                  WHERE workspace_id = ${job.workspaceId} AND status = 'pending'
                    AND deleted_at IS NULL AND created_at < now() - interval '6 hours' RETURNING id`;
            for (const media of stale) {
              yield* jobs.enqueue({
                workspaceId: job.workspaceId,
                payload: {
                  _tag: "DeleteMediaObject",
                  mediaId: Schema.decodeUnknownSync(MediaId)(media.id),
                },
                runAt: new Date(),
                idempotencyKey: `delete-media:${media.id}`,
              });
            }
          })
        );
        return;
      }
      case "MirrorClerkMembership": {
        if (job.payload.action === "remove") {
          yield* clerk.removeMembership(job.payload);
        } else {
          yield* clerk.updateMembership({
            organizationId: job.payload.organizationId,
            externalUserId: job.payload.externalUserId,
            role: job.payload.role ?? "viewer",
          });
        }

        return;
      }
      case "DeliverMessage":
        yield* (yield* MessagingService).deliver(job.payload.messageId);
        return;
      case "BillingReconcile":
        yield* (yield* BillingReconciliation).run({
          billingOwnerUserId: job.payload.ownerId,
        });
        return;
      case "ReconcileBillingAccount":
        yield* (yield* BillingReconciliation).runAccount(
          job.payload.billingAccountId
        );
        return;
      case "ExpireReservation":
        yield* sql`UPDATE quota_reservations SET status = 'expired'
              WHERE id = ${job.payload.reservationId} AND status = 'pending' AND NOT hold_until_settled AND expires_at <= now()`;
        return;
      case "CancellationDeadline":
        return yield* (yield* CancellationService).runRetention(
          job.payload.requestId
        );
      case "LifecycleDeadline":
        return yield* (yield* LifecycleService).runScheduled(
          job.payload.ownerId
        );
      case "AccountLifecycleDeadline":
        return yield* (yield* LifecycleService).runAccountScheduled(
          job.payload.billingAccountId
        );
      case "RepairAutomation":
        yield* (yield* AutomationService).repairTrigger(
          job.payload.profileId,
          job.payload.mediaId
        );
        return;
      default: {
        return yield* Effect.fail(new Error("Unsupported job payload"));
      }
    }
  }).pipe(
    Effect.map((next) => next ?? null),
    Effect.provide(layer),
    Effect.runPromise
  );

/** Persist terminal business status before the object can stop its alarm. */
export const failJob = (
  job: DurableJob,
  error: string,
  layer: Layer.Layer<AppServices>
) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    if (job.payload._tag === "PublishTarget") {
      const targetId = job.payload.targetId;
      const confirmed = yield* sql<{ confirmed: boolean }>`SELECT
        provider_state->'executionOutcome'->>'status' = 'PUBLISHED' AS confirmed
        FROM post_targets WHERE id = ${targetId}`;
      if (confirmed[0]?.confirmed) {
        yield* Effect.promise(() => publishTarget(job, layer));
        return;
      }
      yield* sql.withTransaction(
        Effect.gen(function* () {
          const targets = yield* sql<{ postId: string }>`UPDATE post_targets
          SET status = 'failed', error = ${error}
          WHERE id = ${targetId} AND status IN ('pending', 'publishing')
            AND superseded_at IS NULL RETURNING post_id`;
          if (targets[0]) {
            const statuses = yield* sql<{
              status: "pending" | "publishing" | "published" | "failed";
            }>`
            SELECT status FROM post_targets WHERE post_id = ${targets[0].postId} AND superseded_at IS NULL`;
            yield* sql`UPDATE posts SET status = ${rollupPostStatus(statuses.map((t) => t.status))}::post_status
            WHERE id = ${targets[0].postId}`;
          }
        })
      );
    } else if (job.payload._tag === "PublishArticle") {
      yield* sql`UPDATE article_publications SET
        status = CASE WHEN status = 'running' THEN 'unknown' ELSE 'failed' END,
        error = 'Publication execution stopped without a confirmed result. Check the site before taking further action.', updated_at = now()
        WHERE id = ${job.payload.publicationId} AND workspace_id = ${job.workspaceId} AND status IN ('queued','running')`;
    } else if (job.payload._tag === "PublishChannelMessage") {
      yield* sql`UPDATE channel_message_deliveries SET
        status = CASE WHEN status = 'running' THEN 'unknown' ELSE 'failed' END,
        error = CASE WHEN status = 'running'
          THEN 'Execution stopped without a confirmed result. Check the destination before taking further action.'
          ELSE 'Execution stopped before sending. Nothing was sent.' END, updated_at = now()
        WHERE id = ${job.payload.deliveryId} AND workspace_id = ${job.workspaceId} AND status IN ('queued','running')`;
    } else if (job.payload._tag === "DeliverMessage") {
      yield* sql`UPDATE message_deliveries SET status = 'dead', last_error = ${error}
        WHERE id = ${job.payload.messageId} AND status <> 'sent'`;
    }
  }).pipe(Effect.provide(layer), Effect.runPromise);
