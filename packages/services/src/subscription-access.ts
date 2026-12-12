import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { resolveBillingAccount } from "./workspace-billing";

/** Stop new work while allowing an in-flight provider receipt to be recorded. */
export const stopBillingAccountWorkspaceWork = Effect.fn(
  "stopBillingAccountWorkspaceWork"
)(function* (billingAccountId: string) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql.withTransaction(
    Effect.gen(function* () {
      yield* sql`SELECT id FROM billing_accounts WHERE id = ${billingAccountId} FOR UPDATE`;
      yield* sql`UPDATE automations SET enabled = false WHERE workspace_id IN (
    SELECT id FROM workspaces WHERE billing_account_id = ${billingAccountId})`;
      yield* sql`SELECT a.id FROM articles a JOIN workspaces w ON w.id = a.workspace_id WHERE w.billing_account_id = ${billingAccountId} AND EXISTS (SELECT 1 FROM article_publications p WHERE p.article_id = a.id AND p.status IN ('queued','running')) ORDER BY a.id FOR UPDATE OF a`;
      yield* sql`UPDATE article_publications SET status = CASE WHEN status = 'running' THEN 'unknown' ELSE 'cancelled' END, error = CASE WHEN status = 'running' THEN 'Subscription ended while publishing. Check the remote site before taking further action.' ELSE 'Subscription ended before publishing' END, updated_at = now() WHERE status IN ('queued','running') AND workspace_id IN (SELECT id FROM workspaces WHERE billing_account_id = ${billingAccountId})`;
      yield* sql`SELECT m.id FROM channel_messages m JOIN workspaces w ON w.id = m.workspace_id WHERE w.billing_account_id = ${billingAccountId} AND EXISTS (SELECT 1 FROM channel_message_deliveries d WHERE d.message_id = m.id AND d.status IN ('queued','running')) ORDER BY m.id FOR UPDATE OF m`;
      yield* sql`UPDATE channel_message_deliveries SET status = CASE WHEN status = 'running' THEN 'unknown' ELSE 'cancelled' END, error = CASE WHEN status = 'running' THEN 'Subscription ended while sending. Check the destination before taking further action.' ELSE 'Subscription ended before sending' END, updated_at = now() WHERE status IN ('queued','running') AND workspace_id IN (SELECT id FROM workspaces WHERE billing_account_id = ${billingAccountId})`;
      yield* sql`SELECT p.id FROM posts p JOIN workspaces w ON w.id = p.workspace_id WHERE w.billing_account_id = ${billingAccountId} AND EXISTS (SELECT 1 FROM post_targets t WHERE t.post_id = p.id AND t.status IN ('pending','publishing')) ORDER BY p.id FOR UPDATE OF p`;
      yield* sql`UPDATE posts SET status = 'failed' WHERE status IN ('scheduled','publishing')
    AND workspace_id IN (SELECT id FROM workspaces
      WHERE billing_account_id = ${billingAccountId})`;
      yield* sql`UPDATE post_targets SET status = 'failed', error = 'Subscription ended before publishing could resume', retry_safe = false
    WHERE status = 'pending' AND post_id IN (
      SELECT p.id FROM posts p JOIN workspaces w ON w.id = p.workspace_id
      WHERE w.billing_account_id = ${billingAccountId})`;
    })
  );
});

/** Compatibility for personal subscriptions; a contact is never an agency payer. */
export const stopBilledWorkspaceWork = Effect.fn("stopBilledWorkspaceWork")(
  function* (billingOwnerUserId: string) {
    const account = yield* resolveBillingAccount({
      ownerUserId: billingOwnerUserId,
    }).pipe(Effect.orDie);
    yield* stopBillingAccountWorkspaceWork(account.accountId);
  }
);
