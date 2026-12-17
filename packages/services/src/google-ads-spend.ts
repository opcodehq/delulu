import type {
  ApproveGoogleSpend,
  GoogleAuditRequest,
  GoogleCampaignKey,
  GoogleSpendApproval,
  RevokeGoogleSpend,
} from "@delulu/contracts/google-advertising";
import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import type { AdvertisingSession } from "./advertising-session";
import { googleAdsFailure, verifyGoogleAdsCustomer } from "./google-ads";
import { checkStart } from "./google-ads-campaign";
import { loadDelivery, savedSearchPlan } from "./google-ads-delivery";
import { credentialsFor, recheckAccount } from "./google-ads-grants";
import { confirmSearchConfiguration } from "./google-ads-reconciliation";

type Key = typeof GoogleCampaignKey.Type;
type Approval = typeof GoogleSpendApproval.Type;
type Decision = Omit<
  Approval,
  "approvedAt" | "expiresAt" | "revokedAt" | "usedAt"
> & {
  usedAt: Date | null;
  approvedAt: Date;
  expiresAt: Date;
  revokedAt: Date | null;
};

const decisionFields = (
  sql: SqlClient.SqlClient
) => sql`SELECT revision,approval_id,grant_id,customer_id,campaign_id,budget_id,currency,
 total_budget_micros::text AS total_budget_micros, used_at,approved_at,approved_by,expires_at,revoked_at,revoked_by,
 CASE WHEN used_at IS NOT NULL THEN 'used' WHEN revoked_at IS NOT NULL THEN 'revoked' WHEN expires_at<=clock_timestamp() THEN 'expired' ELSE 'approved' END AS status
`;
function serializeDecision(row: Decision) {
  return {
    ...row,
    usedAt: row.usedAt?.toISOString() ?? null,
    approvedAt: row.approvedAt.toISOString(),
    expiresAt: row.expiresAt.toISOString(),
    revokedAt: row.revokedAt?.toISOString() ?? null,
  };
}

const decision = Effect.fnUntraced(function* (
  input: AdvertisingSession,
  key: Key,
  approvalId?: string
) {
  const sql = yield* SqlClient.SqlClient;
  const [row] =
    yield* sql<Decision>`${decisionFields(sql)} FROM google_ad_spend_approvals WHERE workspace_id=${input.workspaceId} AND revision=${key.revision}
 AND customer_id=${key.customerId} AND grant_id=${key.grantId}
 ${approvalId ? sql`AND approval_id=${approvalId}` : sql``}
 ORDER BY approved_at DESC,approval_id DESC LIMIT 1`;
  if (!row) {
    return null;
  }
  return serializeDecision(row);
});

const paused = Effect.fnUntraced(function* (
  input: AdvertisingSession,
  key: Key,
  lock: boolean
) {
  const { account, record } = yield* loadDelivery(input, key, lock);
  const { campaignId, budgetId } = record;
  if (record.phase !== "paused" || !campaignId || !budgetId) {
    return yield* googleAdsFailure("conflict");
  }
  const plan = yield* savedSearchPlan(key, account, record.draft, true);
  return { account, plan, campaignId, budgetId };
});

export const reviewGoogleSpend = Effect.fnUntraced(function* (
  input: AdvertisingSession,
  key: Key
) {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql.withTransaction(
    Effect.gen(function* () {
      const { plan, campaignId, budgetId } = yield* paused(input, key, true);
      const {
        draft,
        revision,
        providerName,
        timeZone,
        testAccount,
        loginCustomerId,
      } = plan.preview;
      return {
        customerId: key.customerId,
        grantId: key.grantId,
        revision,
        campaignId,
        budgetId,
        draft,
        providerName,
        timeZone,
        testAccount,
        loginCustomerId,
        latest: yield* decision(input, key),
      };
    })
  );
});

type Request = Omit<typeof ApproveGoogleSpend.Type, "action">;
export const checkTerms = Effect.fnUntraced(function* (
  input: AdvertisingSession,
  request: Request,
  lock: boolean
) {
  const saved = yield* paused(input, request, lock);
  const { draft } = saved.plan.preview;
  if (
    !draft.adGroup ||
    saved.campaignId !== request.campaignId ||
    saved.budgetId !== request.budgetId ||
    draft.currency !== request.currency ||
    draft.totalBudgetMicros !== request.totalBudgetMicros
  ) {
    return yield* googleAdsFailure("conflict");
  }
  const latest = yield* decision(input, request);
  const previous =
    latest?.approvalId === request.approvalId
      ? latest
      : latest
        ? yield* decision(input, request, request.approvalId)
        : null;
  if (previous) {
    if (
      previous.approvedBy !== input.auth.userId ||
      previous.campaignId !== request.campaignId ||
      previous.budgetId !== request.budgetId ||
      previous.currency !== request.currency ||
      previous.totalBudgetMicros !== request.totalBudgetMicros
    ) {
      return yield* googleAdsFailure("conflict");
    }
  } else if (latest?.status === "approved") {
    return yield* googleAdsFailure("conflict");
  }
  return { ...saved, previous };
});

export const approveGoogleSpend = Effect.fnUntraced(function* (
  input: AdvertisingSession,
  request: typeof ApproveGoogleSpend.Type
) {
  if (request.action !== "APPROVE_SPEND") {
    return yield* googleAdsFailure("invalid");
  }
  const { account, plan, previous } = yield* checkTerms(input, request, false);
  if (previous) {
    return previous;
  }
  const credentials = yield* credentialsFor(input, account);
  const verified = yield* verifyGoogleAdsCustomer(credentials, account);
  yield* recheckAccount(input, account, verified);
  yield* confirmSearchConfiguration(credentials, plan, request);
  const sql = yield* SqlClient.SqlClient;
  // Serialize competing approvals with revocations, after provider I/O finishes.
  return yield* sql.withTransaction(
    Effect.gen(function* () {
      const current = yield* checkTerms(input, request, true);
      if (current.previous) {
        return current.previous;
      }
      if (current.account.encryptedApp !== account.encryptedApp) {
        return yield* googleAdsFailure("conflict");
      }
      yield* checkStart(current.plan.preview.draft, current.account);
      const created = yield* sql`INSERT INTO google_ad_spend_approvals
 (workspace_id,revision,approval_id,grant_id,customer_id,campaign_id,budget_id,currency,total_budget_micros,approved_by)
 VALUES (${input.workspaceId},${request.revision},${request.approvalId},${request.grantId},${request.customerId},
 ${request.campaignId},${request.budgetId},${request.currency},${request.totalBudgetMicros},${input.auth.userId})
 ON CONFLICT DO NOTHING RETURNING approval_id`;
      if (!created.length) {
        return yield* googleAdsFailure("conflict");
      }
      const receipt = yield* decision(input, request, request.approvalId);
      if (!receipt) {
        return yield* googleAdsFailure("conflict");
      }
      return receipt;
    })
  );
});

export const revokeGoogleSpend = Effect.fnUntraced(function* (
  input: AdvertisingSession,
  request: typeof RevokeGoogleSpend.Type
) {
  if (request.action !== "REVOKE_SPEND") {
    return yield* googleAdsFailure("invalid");
  }
  const sql = yield* SqlClient.SqlClient;
  return yield* sql.withTransaction(
    Effect.gen(function* () {
      yield* loadDelivery(input, request, true);
      yield* sql`UPDATE google_ad_spend_approvals SET revoked_at=clock_timestamp(),revoked_by=${input.auth.userId}
 WHERE workspace_id=${input.workspaceId} AND revision=${request.revision} AND approval_id=${request.approvalId}
 AND grant_id=${request.grantId} AND customer_id=${request.customerId} AND used_at IS NULL AND revoked_at IS NULL AND expires_at>clock_timestamp()`;
      const receipt = yield* decision(input, request, request.approvalId);
      if (!receipt) {
        return yield* googleAdsFailure("conflict");
      }
      return receipt;
    })
  );
});

interface ChangeRow {
  changeId: string;
  approvalId: string | null;
  desiredStatus: "ENABLED" | "PAUSED";
  requestedAt: Date;
  requestedBy: string;
  confirmedAt: Date | null;
  confirmedBy: string | null;
}

export const auditGoogleSpend = Effect.fnUntraced(function* (
  input: AdvertisingSession,
  key: typeof GoogleAuditRequest.Type
) {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql.withTransaction(
    Effect.gen(function* () {
      // Hold the same authorization and grant locks as a spend decision.
      const { record } = yield* loadDelivery(input, key, true);
      const { campaignId, budgetId } = record;
      if (!(campaignId && budgetId)) {
        return yield* googleAdsFailure("conflict");
      }
      const campaign = {
        campaignId,
        budgetId,
        revision: key.revision,
        customerId: key.customerId,
        grantId: key.grantId,
      };
      const { kind, after, limit = 25 } = key;
      const scope = sql`workspace_id=${input.workspaceId} AND revision=${key.revision}`;
      const source =
        kind === "approvals"
          ? sql`google_ad_spend_approvals WHERE ${scope} AND customer_id=${key.customerId} AND grant_id=${key.grantId}`
          : sql`google_ad_campaign_changes WHERE ${scope}`;
      const time = kind === "approvals" ? sql`approved_at` : sql`requested_at`;
      const id = kind === "approvals" ? sql`approval_id` : sql`change_id`;
      let boundary = sql``;
      if (after) {
        // Preserve PostgreSQL microseconds when two requests share a millisecond.
        const [anchor] = yield* sql<{
          stamp: string;
        }>`SELECT ${time}::text AS stamp FROM ${source} AND ${id}=${after}`;
        if (!anchor) {
          return yield* googleAdsFailure("invalid");
        }
        boundary = sql`AND (${time},${id}) < (${anchor.stamp}::timestamptz,${after}::uuid)`;
      }
      const page = sql`FROM ${source} ${boundary} ORDER BY ${time} DESC,${id} DESC LIMIT ${limit + 1}`;
      if (kind === "approvals") {
        const rows = yield* sql<Decision>`${decisionFields(sql)} ${page}`;
        return {
          ...campaign,
          kind,
          entries: rows.slice(0, limit).map(serializeDecision),
          nextCursor: rows.length > limit ? rows[limit - 1]!.approvalId : null,
        } as const;
      }
      const rows =
        yield* sql<ChangeRow>`SELECT change_id,approval_id,desired_status,requested_at,requested_by,confirmed_at,confirmed_by ${page}`;
      return {
        ...campaign,
        kind,
        entries: rows.slice(0, limit).map((row) => ({
          ...row,
          requestedAt: row.requestedAt.toISOString(),
          confirmedAt: row.confirmedAt?.toISOString() ?? null,
        })),
        nextCursor: rows.length > limit ? rows[limit - 1]!.changeId : null,
      } as const;
    })
  );
});
