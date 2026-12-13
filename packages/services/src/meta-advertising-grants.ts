import type { MetaDisconnect } from "@delulu/contracts/meta-advertising";
import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import {
  authorizeMeta,
  type MetaSession,
} from "./meta-advertising-attempt-store";

export const lockMetaGrants = Effect.fnUntraced(function* (
  workspaceId: string
) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`SELECT pg_advisory_xact_lock(hashtextextended(${"meta-ads:" + workspaceId},0))`;
});

// Called under the workspace grant lock after an account moves or is removed.
export const removeUnusedMetaGrants = Effect.fnUntraced(function* (
  workspaceId: string,
  grantId?: string
) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`DELETE FROM meta_ad_grants g WHERE g.workspace_id=${workspaceId}
   ${grantId ? sql`AND g.id=${grantId}` : sql``}
   AND NOT EXISTS(SELECT 1 FROM meta_ad_accounts a WHERE a.workspace_id=g.workspace_id AND a.grant_id=g.id)`;
});

export const listLinkedMetaAccounts = Effect.fn("MetaAds.linked")(function* (
  input: MetaSession,
  after?: string
) {
  const sql = yield* SqlClient.SqlClient;
  const { workspaceId } = input;
  return yield* sql.withTransaction(
    Effect.gen(function* () {
      yield* authorizeMeta(input, true);
      const rows = yield* sql<{
        id: string;
        grantId: string;
        name: string;
        currency: string;
        timeZone: string;
        status: number;
        expiresAt: Date;
        access: "expired" | "retired" | "connected";
      }>`SELECT a.account_id AS id,a.grant_id,a.name,a.currency,a.time_zone,a.account_status AS status,g.expires_at,
 CASE WHEN r.revoked_at IS NOT NULL THEN 'retired'
      WHEN g.encrypted_token IS NULL OR g.expires_at<=statement_timestamp() THEN 'expired' ELSE 'connected' END AS access
 FROM meta_ad_accounts a
 JOIN meta_ad_grants g ON g.workspace_id=a.workspace_id AND g.id=a.grant_id
 JOIN meta_ad_app_revisions r ON r.workspace_id=g.workspace_id AND r.id=g.revision_id
 WHERE a.workspace_id=${workspaceId} AND a.account_id>${after ?? ""}
 ORDER BY a.account_id LIMIT 26`;
      const accounts = rows
        .slice(0, 25)
        .map((row) => ({ ...row, expiresAt: row.expiresAt.toISOString() }));
      return {
        accounts,
        nextCursor: rows.length > 25 ? accounts[24]!.id : null,
      };
    })
  );
});

// Match the grant the operator actually saw. A stale tab must not disconnect a replacement.
export const disconnectMetaAccount = Effect.fn("MetaAds.disconnect")(function* (
  input: MetaSession,
  selection: typeof MetaDisconnect.Type
) {
  const sql = yield* SqlClient.SqlClient;
  const { workspaceId } = input;
  return yield* sql.withTransaction(
    Effect.gen(function* () {
      yield* authorizeMeta(input, true);
      yield* lockMetaGrants(workspaceId);
      const removed = yield* sql`DELETE FROM meta_ad_accounts
 WHERE workspace_id=${workspaceId} AND account_id=${selection.accountId} AND grant_id=${selection.grantId}
 RETURNING account_id`;
      if (removed.length) {
        yield* removeUnusedMetaGrants(workspaceId, selection.grantId);
      }
      return { disconnected: removed.length === 1 };
    })
  );
});
