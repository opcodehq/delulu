import { Context, Effect, Layer } from "effect";
import { SqlClient } from "effect/sql";
import { accountStorageBytes, lockBillingAccount } from "./quota-reservations";
import { resolveBillingAccount } from "./workspace-billing";

export interface ReconciliationResult {
  readonly subscriptionsUpdated: number;
  readonly reservationsExpired: number;
}
export class BillingReconciliation extends Context.Service<
  BillingReconciliation,
  {
    readonly run: (input: {
      readonly billingOwnerUserId: string;
    }) => Effect.Effect<ReconciliationResult>;
    readonly runAccount: (
      billingAccountId: string
    ) => Effect.Effect<ReconciliationResult>;
  }
>()("@delulu/services/BillingReconciliation") {
  static readonly layer = Layer.effect(
    BillingReconciliation,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const runAccount = Effect.fn("BillingReconciliation.runAccount")(
        function* (billingAccountId: string) {
          return yield* sql
            .withTransaction(
              Effect.gen(function* () {
                yield* lockBillingAccount({ accountId: billingAccountId });
                const expired = yield* sql<{
                  count: string;
                }>`WITH changed AS (UPDATE quota_reservations SET status='expired' WHERE billing_account_id=${billingAccountId} AND status='pending' AND NOT hold_until_settled AND expires_at <= now() RETURNING 1) SELECT count(*)::text AS count FROM changed`;
                const storage = yield* accountStorageBytes(billingAccountId);
                const updated = yield* sql<{
                  id: string;
                }>`UPDATE subscriptions s SET
          social_accounts=(SELECT count(*) FROM active_connections c JOIN workspaces w ON w.id=c.workspace_id WHERE w.billing_account_id=${billingAccountId} AND w.deleted_at IS NULL) + (SELECT count(*) FROM cms_connections c JOIN workspaces w ON w.id=c.workspace_id WHERE w.billing_account_id=${billingAccountId} AND w.deleted_at IS NULL AND c.disconnected_at IS NULL) + (SELECT count(*) FROM active_channel_destinations d JOIN workspaces w ON w.id=d.workspace_id WHERE w.billing_account_id=${billingAccountId} AND w.deleted_at IS NULL),
          monthly_posts=(SELECT count(*) FROM posts p JOIN workspaces w ON w.id=p.workspace_id WHERE w.billing_account_id=${billingAccountId} AND w.deleted_at IS NULL AND p.deleted_at IS NULL AND p.created_at >= COALESCE(s.current_period_start,date_trunc('month',now()))) + (SELECT count(*) FROM articles p JOIN workspaces w ON w.id=p.workspace_id WHERE w.billing_account_id=${billingAccountId} AND w.deleted_at IS NULL AND p.created_at >= COALESCE(s.current_period_start,date_trunc('month',now()))) + (SELECT count(*) FROM channel_messages p JOIN workspaces w ON w.id=p.workspace_id WHERE w.billing_account_id=${billingAccountId} AND w.deleted_at IS NULL AND p.created_at >= COALESCE(s.current_period_start,date_trunc('month',now()))),
          media_storage_bytes=${storage},
          transcriptions_used=(SELECT count(*) FROM transcriptions t JOIN workspaces w ON w.id=t.workspace_id WHERE w.billing_account_id=${billingAccountId} AND w.deleted_at IS NULL)
          WHERE s.billing_account_id=${billingAccountId} RETURNING id`;
                return {
                  subscriptionsUpdated: updated.length,
                  reservationsExpired: Number(expired[0]?.count ?? 0),
                };
              })
            )
            .pipe(
              Effect.provideService(SqlClient.SqlClient, sql),
              Effect.orDie
            );
        }
      );
      const run = Effect.fn("BillingReconciliation.run")(function* (input: {
        readonly billingOwnerUserId: string;
      }) {
        const account = yield* resolveBillingAccount({
          ownerUserId: input.billingOwnerUserId,
        }).pipe(Effect.provideService(SqlClient.SqlClient, sql), Effect.orDie);
        return yield* runAccount(account.accountId);
      });
      return BillingReconciliation.of({ run, runAccount });
    })
  );
}
