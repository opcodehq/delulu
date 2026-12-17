import type {
  MetaDisconnect,
  MetaMode,
} from "@delulu/contracts/meta-advertising";
import { Effect, Redacted, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { inspectUserToken, metaAccounts, metaError } from "./meta-advertising";
import {
  authorizeMeta,
  type MetaSession,
  pinnedApp,
  unseal,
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
        mode: MetaMode;
        name: string;
        currency: string;
        timeZone: string;
        status: number;
        expiresAt: Date;
        access: "expired" | "retired" | "connected";
      }>`SELECT a.account_id AS id,a.grant_id,g.mode,a.name,a.currency,a.time_zone,a.account_status AS status,g.expires_at,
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

// Run after locking the old account row so a concurrent approval cannot commit later.
export const withdrawMetaBudgets = Effect.fnUntraced(function* (
  input: MetaSession,
  selections: readonly (typeof MetaDisconnect.Type)[]
) {
  if (!selections.length) {
    return;
  }
  const sql = yield* SqlClient.SqlClient;
  yield* sql`UPDATE meta_ad_budget_approvals b
    SET revoked_at=clock_timestamp(),revoked_by=${input.auth.userId}
    FROM jsonb_to_recordset(${JSON.stringify(selections)}::jsonb) AS old("accountId" text,"grantId" uuid)
    WHERE b.workspace_id=${input.workspaceId} AND b.account_id=old."accountId"
      AND b.grant_id=old."grantId" AND b.revoked_at IS NULL AND b.expires_at>clock_timestamp()`;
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
        yield* withdrawMetaBudgets(input, [selection]);
        yield* removeUnusedMetaGrants(workspaceId, selection.grantId);
      }
      return { disconnected: removed.length === 1 };
    })
  );
});

export function activeMetaGrant(
  sql: SqlClient.SqlClient,
  workspaceId: string,
  query: typeof MetaDisconnect.Type
) {
  return sql` FROM meta_ad_accounts a
 JOIN meta_ad_grants g ON g.workspace_id=a.workspace_id AND g.id=a.grant_id
 JOIN meta_ad_app_revisions r ON r.workspace_id=g.workspace_id AND r.id=g.revision_id
 WHERE a.workspace_id=${workspaceId} AND a.account_id=${query.accountId} AND g.id=${query.grantId}
 AND r.revoked_at IS NULL AND g.encrypted_token IS NOT NULL AND g.expires_at>clock_timestamp()
`;
}

const loadGrant = Effect.fnUntraced(function* (
  input: MetaSession,
  query: typeof MetaDisconnect.Type
) {
  const sql = yield* SqlClient.SqlClient;
  const { workspaceId } = input;
  return yield* sql.withTransaction(
    Effect.gen(function* () {
      yield* authorizeMeta(input, true);
      const [row] = yield* sql<{
        revisionId: string;
        mode: MetaMode;
        appId: string;
        redirectUri: string;
        encryptedSecret: string;
        encryptedToken: string;
        subject: string;
        expiresAt: Date;
        currency: string;
        timeZone: string;
      }>`SELECT g.revision_id,g.mode,r.app_id,r.redirect_uri,r.encrypted_secret,
 g.encrypted_token,g.subject,g.expires_at,a.currency,a.time_zone
 ${activeMetaGrant(sql, workspaceId, query)}
 FOR SHARE OF a,g,r`;
      if (!row) {
        return yield* metaError("denied");
      }
      return row;
    })
  );
});

export const openMetaGrant = Effect.fnUntraced(function* (
  input: MetaSession,
  query: typeof MetaDisconnect.Type,
  mode: MetaMode
) {
  const { accountId, grantId } = query;
  const grant = yield* loadGrant(input, query);
  const { currency, timeZone } = grant;
  const value = yield* unseal(grant.encryptedToken);
  const bound = Schema.Struct({
    provider: Schema.Literal("meta"),
    mode: Schema.Literal(grant.mode),
    workspaceId: Schema.Literal(input.workspaceId),
    revisionId: Schema.Literal(grant.revisionId),
    grantId: Schema.Literal(grantId),
    subject: Schema.Literal(grant.subject),
    expiresAt: Schema.Literal(grant.expiresAt.getTime()),
    token: Schema.NonEmptyString,
  });
  if (!Schema.is(bound)(value)) {
    return yield* metaError("denied");
  }
  if (mode === "manage" && grant.mode !== "manage") {
    return yield* metaError("denied");
  }
  const app = yield* pinnedApp(input.workspaceId, grant);
  const token = Redacted.make(value.token);
  const reader = yield* metaAccounts(app, token, mode);
  // Never hold SQL locks across provider calls or send a report after a disconnect.
  const recheck = Effect.fnUntraced(function* () {
    const current = yield* loadGrant(input, query);
    if (
      current.mode !== grant.mode ||
      current.encryptedToken !== grant.encryptedToken ||
      current.revisionId !== grant.revisionId ||
      current.subject !== grant.subject ||
      current.expiresAt.getTime() !== grant.expiresAt.getTime() ||
      current.currency !== currency ||
      current.timeZone !== timeZone
    ) {
      return yield* metaError("denied");
    }
  });
  const verify = Effect.fnUntraced(function* () {
    if (mode === "manage") {
      const current = yield* inspectUserToken(app, token, "manage");
      if (current.subject !== grant.subject) {
        return yield* metaError("denied");
      }
      yield* recheck();
    }
    const account = yield* reader.verify(accountId);
    if (account.currency !== currency || account.timeZone !== timeZone) {
      return yield* metaError("conflict");
    }
    yield* recheck();
    return account;
  });
  return { grant, reader, verify, recheck };
});
