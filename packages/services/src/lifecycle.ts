import { Context, DateTime, Effect, Layer } from "effect";
import { SqlClient } from "effect/sql";
import { JobService } from "./jobs";
import { MessagingService } from "./messaging";
import { resolveBillingAccount } from "./workspace-billing";

interface AccountEvent {
  readonly billingAccountId: string;
  readonly event: string;
  readonly properties?: Readonly<Record<string, unknown>>;
  readonly idempotencyKey?: string;
  readonly touchActivity?: boolean;
}

export class LifecycleService extends Context.Service<
  LifecycleService,
  {
    readonly record: (
      input: Omit<AccountEvent, "billingAccountId"> & {
        readonly billingOwnerUserId: string;
      }
    ) => Effect.Effect<void>;
    readonly recordAccount: (input: AccountEvent) => Effect.Effect<void>;
    readonly syncWorkspace: (input: {
      readonly workspaceId: string;
      readonly event?: string;
      readonly idempotencyKey?: string;
    }) => Effect.Effect<void>;
    readonly runScheduled: (ownerId: string) => Effect.Effect<number | null>;
    readonly runAccountScheduled: (
      billingAccountId: string
    ) => Effect.Effect<number | null>;
  }
>()("@delulu/services/LifecycleService") {
  static readonly layer = Layer.effect(
    LifecycleService,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const jobs = yield* JobService;
      const messaging = yield* MessagingService;
      const subject = (accountId: string) =>
        resolveBillingAccount({ accountId }).pipe(
          Effect.provideService(SqlClient.SqlClient, sql),
          Effect.orDie
        );
      const personal = (ownerUserId: string) =>
        resolveBillingAccount({ ownerUserId }).pipe(
          Effect.provideService(SqlClient.SqlClient, sql),
          Effect.orDie
        );
      const recipients = (accountId: string) =>
        sql<{ userId: string; email: string }>`WITH financial AS (
      SELECT owner_user_id AS user_id FROM billing_accounts WHERE id = ${accountId} AND owner_user_id IS NOT NULL
      UNION SELECT user_id FROM billing_account_members WHERE billing_account_id = ${accountId} AND role IN ('owner','admin')
    ) SELECT u.id AS user_id, u.email FROM financial f JOIN users u ON u.id = f.user_id WHERE u.email IS NOT NULL`.pipe(
          Effect.orDie
        );
      const scheduleAccount = Effect.fn("LifecycleService.scheduleAccount")(
        function* (accountId: string) {
          yield* jobs.enqueue({
            workspaceId: accountId,
            payload: {
              _tag: "AccountLifecycleDeadline",
              billingAccountId: accountId,
            },
            runAt: new Date(),
            idempotencyKey: `lifecycle-account:${accountId}`,
          });
          yield* jobs.enqueue({
            workspaceId: accountId,
            payload: {
              _tag: "ReconcileBillingAccount",
              billingAccountId: accountId,
            },
            runAt: new Date(),
            idempotencyKey: `billing-reconcile-account:${accountId}`,
          });
        }
      );
      const recordAccount = Effect.fn("LifecycleService.recordAccount")(
        function* (input: AccountEvent) {
          const account = yield* subject(input.billingAccountId);
          if (input.touchActivity !== false) {
            yield* sql`UPDATE billing_accounts SET last_active_at = now() WHERE id = ${account.accountId} AND last_active_at < now() - interval '5 minutes'`.pipe(
              Effect.orDie
            );
            if (account.kind === "personal") {
              yield* sql`UPDATE users SET last_active_at = now() WHERE id = ${account.ownerUserId} AND last_active_at < now() - interval '5 minutes'`.pipe(
                Effect.orDie
              );
            }
            yield* scheduleAccount(account.accountId);
          }
          for (const recipient of yield* recipients(account.accountId)) {
            yield* messaging.track({
              userId: recipient.userId,
              email: recipient.email,
              event: input.event,
              properties: {
                ...input.properties,
                billing_account_id: account.accountId,
              },
              billingAccountId: account.accountId,
              idempotencyKey: input.idempotencyKey
                ? account.kind === "personal"
                  ? input.idempotencyKey
                  : `${input.idempotencyKey}:${account.accountId}:${recipient.userId}`
                : undefined,
            });
          }
        }
      );
      const record = Effect.fn("LifecycleService.record")(function* (
        input: Omit<AccountEvent, "billingAccountId"> & {
          readonly billingOwnerUserId: string;
        }
      ) {
        return yield* recordAccount({
          ...input,
          billingAccountId: (yield* personal(input.billingOwnerUserId))
            .accountId,
        });
      });
      const syncWorkspace = Effect.fn("LifecycleService.syncWorkspace")(
        function* (input: {
          workspaceId: string;
          event?: string;
          idempotencyKey?: string;
        }) {
          const rows = yield* sql<{
            billingAccountId: string;
            ownerUserId: string | null;
            email: string | null;
            connections: string;
            instagramConnections: string;
            instagramAutomations: string;
          }>`SELECT w.billing_account_id, a.owner_user_id, u.email,
        (SELECT count(*)::text FROM active_connections c WHERE c.workspace_id = w.id) AS connections,
        (SELECT count(*)::text FROM active_connections c WHERE c.workspace_id = w.id AND lower(c.platform) = 'instagram') AS instagram_connections,
        (SELECT count(*)::text FROM automations m WHERE m.workspace_id = w.id AND lower(m.platform) = 'instagram') AS instagram_automations
        FROM workspaces w JOIN billing_accounts a ON a.id = w.billing_account_id LEFT JOIN users u ON u.id = a.owner_user_id WHERE w.id = ${input.workspaceId} AND w.deleted_at IS NULL`.pipe(
            Effect.orDie
          );
          const row = rows[0];
          if (!row) {
            return;
          }
          const attributes = {
            connected_account_count: Number(row.connections),
            instagram_connected: Number(row.instagramConnections) > 0,
            has_instagram_automation: Number(row.instagramAutomations) > 0,
          };
          if (row.ownerUserId && row.email) {
            yield* messaging.identify({
              userId: row.ownerUserId,
              email: row.email,
              attributes,
              idempotencyKey: `workspace:${input.workspaceId}:identify:${input.idempotencyKey ?? crypto.randomUUID()}`,
            });
          }
          // Activity comes from a recorded workspace mutation, never an arbitrary
          // client-supplied account or a read-only dashboard request.
          yield* recordAccount({
            billingAccountId: row.billingAccountId,
            event: input.event ?? "workspace_updated",
            properties: { ...attributes, workspace_id: input.workspaceId },
            idempotencyKey: input.idempotencyKey,
          });
        }
      );
      const runAccountScheduled = Effect.fn(
        "LifecycleService.runAccountScheduled"
      )(function* (accountId: string) {
        const rows = yield* sql<{
          lastActiveAt: Date;
          ownerUserId: string | null;
        }>`SELECT a.last_active_at, a.owner_user_id FROM billing_accounts a JOIN subscriptions s ON s.billing_account_id = a.id
        WHERE a.id = ${accountId} AND s.status IN ('active','trialing') AND NOT EXISTS (SELECT 1 FROM cancellation_requests c WHERE c.billing_account_id = a.id AND c.provider_subscription_id = s.provider_subscription_id AND c.status IN ('scheduled','effective','deleting','deleted'))`.pipe(
          Effect.orDie
        );
        const row = rows[0];
        if (!row) {
          return null;
        }
        const now = DateTime.toEpochMillis(yield* DateTime.now);
        const inactiveDays = Math.floor(
          (now - row.lastActiveAt.getTime()) / 86_400_000
        );
        const bucketRows = yield* sql<{
          bucket: string;
        }>`SELECT to_char(now(), 'IYYY-IW') AS bucket`.pipe(Effect.orDie);
        const bucket = bucketRows[0]!.bucket;
        const identity = row.ownerUserId ?? accountId;
        if ([7, 14, 30].includes(inactiveDays)) {
          yield* recordAccount({
            billingAccountId: accountId,
            event: "user_inactive",
            properties: { inactive_days: inactiveDays },
            idempotencyKey: `inactive:${identity}:${inactiveDays}:${bucket}`,
            touchActivity: false,
          });
        }
        if (inactiveDays < 7) {
          const usage = yield* sql<{
            posts: string;
            articles: string;
            automations: string;
          }>`SELECT
          (SELECT count(*)::text FROM posts p JOIN workspaces w ON w.id = p.workspace_id WHERE w.billing_account_id = ${accountId} AND p.created_at >= now() - interval '7 days') AS posts,
          (SELECT count(*)::text FROM articles p JOIN workspaces w ON w.id = p.workspace_id WHERE w.billing_account_id = ${accountId} AND p.created_at >= now() - interval '7 days') AS articles,
          (SELECT count(*)::text FROM automation_runs r JOIN workspaces w ON w.id = r.workspace_id WHERE w.billing_account_id = ${accountId} AND r.started_at >= now() - interval '7 days') AS automations`.pipe(
            Effect.orDie
          );
          yield* recordAccount({
            billingAccountId: accountId,
            event: "weekly_usage_digest",
            properties: {
              posts_created: Number(usage[0]?.posts ?? 0),
              articles_created: Number(usage[0]?.articles ?? 0),
              automation_runs: Number(usage[0]?.automations ?? 0),
            },
            idempotencyKey: `weekly:${identity}:${bucket}`,
            touchActivity: false,
          });
        }
        const monday = new Date(now);
        monday.setUTCHours(0, 0, 0, 0);
        monday.setUTCDate(
          monday.getUTCDate() + ((8 - monday.getUTCDay()) % 7 || 7)
        );
        return Math.min(
          ...[
            monday.getTime(),
            ...[7, 14, 30].map(
              (days) => row.lastActiveAt.getTime() + days * 86_400_000
            ),
          ].filter((deadline) => deadline > now)
        );
      });
      const runScheduled = Effect.fn("LifecycleService.runScheduled")(
        function* (ownerId: string) {
          return yield* runAccountScheduled(
            (yield* personal(ownerId)).accountId
          );
        }
      );
      return LifecycleService.of({
        record,
        recordAccount,
        syncWorkspace,
        runScheduled,
        runAccountScheduled,
      });
    })
  );
}
