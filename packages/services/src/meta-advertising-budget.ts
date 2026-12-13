import type {
  ApproveMetaBudget,
  MetaBudgetAuditRequest,
  MetaBudgetDecision,
  MetaCampaignKey,
  RevokeMetaBudget,
} from "@delulu/contracts/meta-advertising";
import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import type { AdvertisingSession } from "./advertising-session";
import { metaError } from "./meta-advertising";
import { pausedMetaCampaign } from "./meta-advertising-campaign";

type Key = typeof MetaCampaignKey.Type;
type Approval = typeof ApproveMetaBudget.Type;
type Decision = typeof MetaBudgetDecision.Type;
type Row = Omit<Decision, "approvedAt" | "expiresAt" | "revokedAt"> & {
  approvedAt: Date;
  expiresAt: Date;
  revokedAt: Date | null;
};

const decisionFields = (
  sql: SqlClient.SqlClient
) => sql`SELECT revision,grant_id,account_id,campaign_id,approval_id,currency,lifetime_budget_minor::text AS lifetime_budget_minor,
 approved_at,approved_by,expires_at,revoked_at,revoked_by,
 CASE WHEN revoked_at IS NOT NULL THEN 'revoked' WHEN expires_at<=clock_timestamp() THEN 'expired' ELSE 'approved' END AS status
`;
const decisionSource = (
  sql: SqlClient.SqlClient,
  input: AdvertisingSession,
  key: Key
) => sql` FROM meta_ad_budget_approvals WHERE workspace_id=${input.workspaceId} AND revision=${key.revision}
 AND account_id=${key.accountId} AND grant_id=${key.grantId}
`;
function serialize(row: Row): Decision {
  return {
    ...row,
    approvedAt: row.approvedAt.toISOString(),
    expiresAt: row.expiresAt.toISOString(),
    revokedAt: row.revokedAt?.toISOString() ?? null,
  };
}
const decision = Effect.fnUntraced(function* (
  input: AdvertisingSession,
  key: Key,
  id?: string
) {
  const sql = yield* SqlClient.SqlClient;
  const [row] =
    yield* sql<Row>`${decisionFields(sql)} ${decisionSource(sql, input, key)}
 ${id ? sql`AND approval_id=${id}` : sql``}
 ORDER BY sequence_id DESC LIMIT 1`;
  return row ? serialize(row) : null;
});

export const auditMetaBudget = Effect.fnUntraced(function* (
  input: AdvertisingSession,
  key: typeof MetaBudgetAuditRequest.Type
) {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql.withTransaction(
    Effect.gen(function* () {
      const { campaignId } = yield* pausedMetaCampaign(input, key, true);
      const { revision, accountId, grantId, after, limit = 25 } = key;
      const source = decisionSource(sql, input, key);
      let boundary = sql``;
      if (after) {
        const [anchor] = yield* sql<{
          sequenceId: string;
        }>`SELECT sequence_id::text AS sequence_id ${source} AND approval_id=${after}`;
        if (!anchor) {
          return yield* metaError("invalid");
        }
        boundary = sql`AND sequence_id<${anchor.sequenceId}::bigint`;
      }
      const rows =
        yield* sql<Row>`${decisionFields(sql)} ${source} ${boundary} ORDER BY sequence_id DESC LIMIT ${limit + 1}`;
      return {
        campaignId,
        revision,
        accountId,
        grantId,
        entries: rows.slice(0, limit).map(serialize),
        nextCursor: rows.length > limit ? rows[limit - 1]!.approvalId : null,
      };
    })
  );
});

export const reviewMetaBudget = Effect.fnUntraced(function* (
  input: AdvertisingSession,
  key: Key
) {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql.withTransaction(
    Effect.gen(function* () {
      const { draft, timeZone, campaignId } = yield* pausedMetaCampaign(
        input,
        key,
        true
      );
      return {
        ...key,
        draft,
        timeZone,
        campaignId,
        latest: yield* decision(input, key),
      };
    })
  );
});

const check = Effect.fnUntraced(function* (
  input: AdvertisingSession,
  request: Approval,
  lock: boolean
) {
  const saved = yield* pausedMetaCampaign(input, request, lock);
  if (
    saved.campaignId !== request.campaignId ||
    saved.draft.currency !== request.currency ||
    saved.draft.lifetimeBudgetMinor !== request.lifetimeBudgetMinor
  ) {
    return yield* metaError("conflict");
  }
  const previous = yield* decision(input, request, request.approvalId);
  if (previous) {
    if (
      previous.approvedBy !== input.auth.userId ||
      previous.campaignId !== request.campaignId ||
      previous.currency !== request.currency ||
      previous.lifetimeBudgetMinor !== request.lifetimeBudgetMinor
    ) {
      return yield* metaError("conflict");
    }
  } else if ((yield* decision(input, request))?.status === "approved") {
    return yield* metaError("conflict");
  }
  return { ...saved, previous };
});

export const approveMetaBudget = Effect.fnUntraced(function* (
  input: AdvertisingSession,
  request: Approval
) {
  if (request.action !== "APPROVE_BUDGET") {
    return yield* metaError("invalid");
  }
  const saved = yield* check(input, request, false);
  if (saved.previous) {
    return saved.previous;
  }
  yield* saved.verify();
  yield* saved.reader.confirmPausedCampaign(saved.draft, saved.campaignId);
  const sql = yield* SqlClient.SqlClient;
  // Serialize with competing decisions only after the remote read finishes.
  return yield* sql.withTransaction(
    Effect.gen(function* () {
      yield* saved.recheck();
      const current = yield* check(input, request, true);
      if (current.previous) {
        return current.previous;
      }
      const created = yield* sql`INSERT INTO meta_ad_budget_approvals
 (workspace_id,revision,approval_id,grant_id,account_id,campaign_id,currency,lifetime_budget_minor,approved_by,approved_at,expires_at)
 SELECT ${input.workspaceId},${request.revision},${request.approvalId},${request.grantId},${request.accountId},${request.campaignId},
 ${request.currency},${request.lifetimeBudgetMinor},${input.auth.userId},stamp,stamp+interval '15 minutes' FROM (SELECT clock_timestamp() AS stamp) t
 ON CONFLICT DO NOTHING RETURNING approval_id`;
      if (!created.length) {
        return yield* metaError("conflict");
      }
      return (yield* decision(input, request, request.approvalId))!;
    })
  );
});

export const revokeMetaBudget = Effect.fnUntraced(function* (
  input: AdvertisingSession,
  request: typeof RevokeMetaBudget.Type
) {
  if (request.action !== "REVOKE_BUDGET") {
    return yield* metaError("invalid");
  }
  const sql = yield* SqlClient.SqlClient;
  return yield* sql.withTransaction(
    Effect.gen(function* () {
      yield* pausedMetaCampaign(input, request, true);
      const existing = yield* decision(input, request, request.approvalId);
      if (!existing) {
        return yield* metaError("conflict");
      }
      if (existing.status !== "approved") {
        return existing;
      }
      yield* sql`UPDATE meta_ad_budget_approvals SET revoked_at=clock_timestamp(),revoked_by=${input.auth.userId}
 WHERE workspace_id=${input.workspaceId} AND revision=${request.revision} AND approval_id=${request.approvalId}
 AND revoked_at IS NULL AND expires_at>clock_timestamp()`;
      return (yield* decision(input, request, request.approvalId))!;
    })
  );
});
