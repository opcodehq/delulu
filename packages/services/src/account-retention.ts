import { DateTime, Effect } from "effect";
import { SqlClient } from "effect/sql";
import { lockBillingAccount } from "./billing-operation";
import type { CancellationImpactView } from "./cancellation";
import type { makeCancellationNotifications } from "./cancellation-notifications";
import type { R2Service } from "./r2";
import { stopBillingAccountWorkspaceWork } from "./subscription-access";

interface RetentionRequest {
  readonly id: string;
  readonly billingAccountId: string;
  readonly status: string;
  readonly scheduledFor: Date | null;
  readonly dataDeletionAt: Date | null;
  readonly providerOperation: string | null;
}
interface StoredObject {
  readonly id: string;
  readonly workspaceId: string;
  readonly bucketKey: string;
  readonly uploadBucketKey: string | null;
  readonly kind: "media" | "file_version" | "snapshot";
}

export const makeAccountRetention = (
  sql: SqlClient.SqlClient,
  r2: R2Service["Service"],
  notifications: ReturnType<typeof makeCancellationNotifications>,
  impact: (accountId: string) => Effect.Effect<CancellationImpactView>
) =>
  Effect.fn("CancellationService.runRetention")(
    function* (requestId: string) {
      const rows =
        yield* sql<RetentionRequest>`SELECT id, billing_account_id, status, scheduled_for, data_deletion_at, provider_operation FROM cancellation_requests WHERE id = ${requestId} AND status IN ('scheduled','effective','deleting','deleted') AND data_deletion_at IS NOT NULL`.pipe(
          Effect.orDie
        );
      const request = rows[0];
      if (!request) {
        return null;
      }
      if (request.status === "deleted") {
        yield* notifications.notify({
          accountId: request.billingAccountId,
          requestId,
          messageType: "data_deleted",
          title: "Workspace data permanently deleted",
          message:
            "The workspaces funded by the cancelled account and their product data have been deleted.",
          finalReceipt: true,
        });
        return null;
      }
      const now = DateTime.toEpochMillis(yield* DateTime.now);
      const deletionAt = request.dataDeletionAt!.getTime();
      const remaining = deletionAt - now;
      if (request.status === "scheduled") {
        yield* notifications.notify({
          accountId: request.billingAccountId,
          requestId,
          messageType: "cancellation_scheduled",
          title: "Subscription cancellation scheduled",
          message:
            "The listed workspaces and their product data will be deleted unless the account subscription is restored before the recovery deadline.",
        });
      }
      if (remaining <= 30 * 86_400_000 && remaining > 7 * 86_400_000) {
        yield* notifications.notify({
          accountId: request.billingAccountId,
          requestId,
          messageType: "deletion_warning_30d",
          title: "Your workspaces will be deleted in 30 days",
          message:
            "Restore the account subscription before its recovery deadline to prevent permanent deletion.",
        });
      }
      if (remaining <= 7 * 86_400_000 && remaining > 0) {
        yield* notifications.notify({
          accountId: request.billingAccountId,
          requestId,
          messageType: "deletion_warning_7d",
          title: "Your workspaces will be deleted in 7 days",
          message:
            "This is the final recovery warning before permanent deletion.",
        });
      }
      if (remaining > 0) {
        return (
          [
            deletionAt - 30 * 86_400_000,
            deletionAt - 7 * 86_400_000,
            deletionAt,
          ].find((deadline) => deadline > now) ?? null
        );
      }
      const claimed = yield* sql
        .withTransaction(
          Effect.gen(function* () {
            yield* lockBillingAccount(sql, request.billingAccountId);
            const current =
              yield* sql<RetentionRequest>`SELECT id, billing_account_id, status, scheduled_for, data_deletion_at, provider_operation FROM cancellation_requests WHERE id = ${requestId} AND billing_account_id = ${request.billingAccountId} FOR UPDATE`;
            const row = current[0];
            if (
              !row?.dataDeletionAt ||
              row.dataDeletionAt.getTime() > now ||
              !["effective", "deleting"].includes(row.status)
            ) {
              return false;
            }
            if (row.providerOperation) {
              return false;
            }
            const subscriptions = yield* sql<{
              active: boolean;
            }>`SELECT EXISTS (SELECT 1 FROM subscriptions WHERE billing_account_id = ${request.billingAccountId} AND status IN ('active','trialing')) AS active`;
            if (subscriptions[0]?.active) {
              return false;
            }
            if (row.status === "effective") {
              const currentImpact = yield* impact(request.billingAccountId);
              yield* notifications.refreshRecipients(
                request.billingAccountId,
                requestId
              );
              yield* sql`UPDATE cancellation_requests SET status = 'deleting', impact = ${JSON.stringify(currentImpact)}::jsonb WHERE id = ${requestId}`;
            }
            yield* stopBillingAccountWorkspaceWork(request.billingAccountId);
            return true;
          })
        )
        .pipe(Effect.orDie);
      if (!claimed) {
        const active = yield* sql<{
          status: string;
        }>`SELECT status FROM cancellation_requests WHERE id = ${requestId}`.pipe(
          Effect.orDie
        );
        return active[0] &&
          ["scheduled", "effective", "deleting"].includes(active[0].status)
          ? now + 5 * 60_000
          : null;
      }
      const objects = yield* sql<StoredObject>`SELECT * FROM (
    SELECT m.id, m.workspace_id, m.bucket_key, m.upload_bucket_key, 'media'::text AS kind FROM media m JOIN workspaces w ON w.id = m.workspace_id WHERE w.billing_account_id = ${request.billingAccountId}
    UNION ALL SELECT v.id, f.workspace_id, v.bucket_key, v.upload_bucket_key, 'file_version'::text AS kind FROM workspace_file_versions v JOIN workspace_files f ON f.id = v.file_id JOIN workspaces w ON w.id = f.workspace_id WHERE w.billing_account_id = ${request.billingAccountId}
    UNION ALL SELECT s.id, s.workspace_id, s.backup_bucket_key AS bucket_key, NULL::text AS upload_bucket_key, 'snapshot'::text AS kind FROM workspace_snapshots s JOIN workspaces w ON w.id = s.workspace_id WHERE w.billing_account_id = ${request.billingAccountId} AND s.backup_bucket_key IS NOT NULL
  ) owned ORDER BY workspace_id, kind, id LIMIT 3`.pipe(Effect.orDie);
      const batchStarted = DateTime.toEpochMillis(yield* DateTime.now);
      for (const object of objects) {
        if (
          DateTime.toEpochMillis(yield* DateTime.now) - batchStarted >=
          20_000
        ) {
          break;
        }
        // The irreversible deleting claim freezes recovery and ownership transfers.
        // Keep all network work outside database transactions; confirm the same
        // account/request/workspace again before removing its durable object row.
        const removePayload = object.uploadBucketKey
          ? Effect.gen(function* () {
              yield* r2.retireUpload(object.uploadBucketKey!);
              yield* r2.retireUpload(object.bucketKey);
            })
          : r2.remove(object.bucketKey);
        const removed = yield* removePayload.pipe(
          Effect.timeout("10 seconds"),
          Effect.result
        );
        if (removed._tag === "Failure") {
          continue;
        }
        yield* sql
          .withTransaction(
            Effect.gen(function* () {
              yield* lockBillingAccount(sql, request.billingAccountId);
              const deleting =
                yield* sql`SELECT id FROM cancellation_requests WHERE id = ${requestId} AND billing_account_id = ${request.billingAccountId} AND status = 'deleting' FOR UPDATE`;
              if (!deleting[0]) {
                return;
              }
              const workspace =
                yield* sql`SELECT id FROM workspaces WHERE id = ${object.workspaceId} AND billing_account_id = ${request.billingAccountId} FOR UPDATE`;
              if (!workspace[0]) {
                return;
              }
              if (object.kind === "media") {
                yield* sql`DELETE FROM media WHERE id = ${object.id} AND workspace_id = ${object.workspaceId} AND bucket_key = ${object.bucketKey}`;
              } else if (object.kind === "file_version") {
                yield* sql`UPDATE workspace_files SET current_version_id = NULL WHERE workspace_id = ${object.workspaceId} AND current_version_id = ${object.id}`;
                yield* sql`DELETE FROM workspace_file_versions WHERE id = ${object.id} AND bucket_key = ${object.bucketKey}`;
              } else {
                yield* sql`UPDATE workspace_snapshots SET backup_bucket_key = NULL WHERE id = ${object.id} AND workspace_id = ${object.workspaceId} AND backup_bucket_key = ${object.bucketKey}`;
              }
            })
          )
          .pipe(Effect.orDie);
      }
      if (objects.length > 0) {
        return now + 30_000;
      }
      const deleted = yield* sql
        .withTransaction(
          Effect.gen(function* () {
            yield* lockBillingAccount(sql, request.billingAccountId);
            const active =
              yield* sql`SELECT id FROM cancellation_requests WHERE id = ${requestId} AND billing_account_id = ${request.billingAccountId} AND status = 'deleting' AND provider_operation IS NULL FOR UPDATE`;
            if (!active[0]) {
              return false;
            }
            const workspaceRows = yield* sql<{
              id: string;
            }>`SELECT id FROM workspaces WHERE billing_account_id = ${request.billingAccountId} ORDER BY id FOR UPDATE`;
            if (workspaceRows.length > 0) {
              yield* notifications.refreshRecipients(
                request.billingAccountId,
                requestId
              );
              const remainingObjects = yield* sql<{
                present: boolean;
              }>`SELECT EXISTS (
        SELECT 1 FROM media m JOIN workspaces w ON w.id = m.workspace_id WHERE w.billing_account_id = ${request.billingAccountId}
        UNION ALL SELECT 1 FROM workspace_file_versions v JOIN workspace_files f ON f.id = v.file_id JOIN workspaces w ON w.id = f.workspace_id WHERE w.billing_account_id = ${request.billingAccountId}
        UNION ALL SELECT 1 FROM workspace_snapshots s JOIN workspaces w ON w.id = s.workspace_id WHERE w.billing_account_id = ${request.billingAccountId} AND s.backup_bucket_key IS NOT NULL
      ) AS present`;
              if (remainingObjects[0]?.present) {
                return false;
              }
              yield* sql`UPDATE workspaces SET parent_org_id = NULL WHERE parent_org_id IN ${sql.in(workspaceRows.map((row) => row.id))}`;
              // Workspace-bound OAuth codes/refresh tokens and API keys cascade. Global
              // user grants must remain valid for other billing accounts.
              yield* sql`DELETE FROM workspaces WHERE billing_account_id = ${request.billingAccountId}`;
            }
            // Source-derived capacity is empty only after every owned workspace and
            // object has been removed. Keep period financial usage until the next
            // verified subscription generation resets it through normal billing.
            yield* sql`UPDATE subscriptions SET social_accounts = 0, media_storage_bytes = 0, monthly_posts = 0, transcriptions_used = 0 WHERE billing_account_id = ${request.billingAccountId}`;
            yield* sql`UPDATE cancellation_requests SET status = 'deleted', completed_at = now() WHERE id = ${requestId}`;
            return true;
          })
        )
        .pipe(Effect.orDie);
      if (deleted) {
        yield* notifications.notify({
          accountId: request.billingAccountId,
          requestId,
          messageType: "data_deleted",
          title: "Workspace data permanently deleted",
          message:
            "The listed workspaces and their product data have been deleted.",
          finalReceipt: true,
        });
      }
      return deleted ? null : now + 30_000;
    },
    Effect.provideService(SqlClient.SqlClient, sql)
  );
