import type {
  GoogleCampaignKey,
  GoogleCampaignState,
  GoogleSearchDraft,
} from "@delulu/contracts/google-advertising";
import { Effect, Option } from "effect";
import { SqlClient } from "effect/sql";
import type { AdvertisingSession } from "./advertising-session";
import {
  googleAdsFailure,
  sendPausedSearch,
  validateGoogleAdsOperations,
  verifyGoogleAdsCustomer,
} from "./google-ads";
import {
  buildSearchPlan,
  parseSearchDraft,
  searchCampaignPlan,
} from "./google-ads-campaign";
import {
  credentialsFor,
  loadAccount,
  recheckAccount,
  type SavedAccount,
} from "./google-ads-grants";
import { confirmSearchConfiguration } from "./google-ads-reconciliation";
import { grantBinding } from "./google-ads-store";
export const previewGoogleSearch = Effect.fnUntraced(function* (
  input: AdvertisingSession,
  request: typeof GoogleSearchDraft.Type
) {
  const draft = yield* parseSearchDraft(request);
  const row = yield* loadAccount(input, draft);
  const plan = yield* searchCampaignPlan(draft, row, grantBinding(row));
  const credentials = yield* credentialsFor(input, row);
  const account = yield* verifyGoogleAdsCustomer(credentials, row);
  yield* recheckAccount(input, row, account);
  yield* validateGoogleAdsOperations(credentials, account, plan.operations);
  yield* recheckAccount(input, row, account);
  const sql = yield* SqlClient.SqlClient;
  yield* sql.withTransaction(
    Effect.gen(function* () {
      const active = yield* loadAccount(input, draft, true);
      if (grantBinding(active) !== grantBinding(row)) {
        return yield* googleAdsFailure("conflict");
      }
      const saved =
        yield* sql`INSERT INTO google_ad_campaigns (workspace_id,revision,grant_id,customer_id,draft,previewed_by)
    VALUES (${input.workspaceId},${plan.preview.revision},${row.grantId},${row.customerId},${JSON.stringify(draft)}::jsonb,${input.auth.userId})
    ON CONFLICT (workspace_id,revision) DO UPDATE SET validated_at=clock_timestamp(),previewed_by=excluded.previewed_by
    WHERE google_ad_campaigns.phase='previewed' RETURNING revision`;
      if (!saved.length) {
        return yield* googleAdsFailure("conflict");
      }
    })
  );
  return plan.preview;
});

type Key = typeof GoogleCampaignKey.Type;
type State = typeof GoogleCampaignState.Type;
interface RecordRow {
  phase: State["phase"];
  draft: unknown;
  fresh: boolean;
  campaignId: string | null;
  budgetId: string | null;
  confirmedAt: Date | null;
  changeId: string | null;
}
const effectivePhase = (sql: SqlClient.SqlClient) =>
  sql`CASE WHEN phase='creating' AND requested_at<=clock_timestamp()-interval '60 seconds' THEN 'uncertain'
 WHEN phase='activating' AND changed_at<=clock_timestamp()-interval '60 seconds' THEN 'activation_uncertain'
 WHEN phase='pausing' AND changed_at<=clock_timestamp()-interval '60 seconds' THEN 'pause_uncertain'
 ELSE phase END AS phase`;
export const loadDelivery = Effect.fnUntraced(function* (
  input: AdvertisingSession,
  key: Key,
  lock = false
) {
  const account = yield* loadAccount(input, key, lock);
  const sql = yield* SqlClient.SqlClient;
  const [record] =
    yield* sql<RecordRow>`SELECT draft, campaign_id,budget_id,confirmed_at,change_id,
   previewed_by=${input.auth.userId} AND validated_at>clock_timestamp()-interval '15 minutes' AS fresh,
   ${effectivePhase(sql)}
   FROM google_ad_campaigns WHERE workspace_id=${input.workspaceId} AND grant_id=${key.grantId}
   AND customer_id=${key.customerId} AND revision=${key.revision} ${lock ? sql`FOR UPDATE` : sql``}`;
  if (!record) {
    return yield* googleAdsFailure("denied");
  }
  return { account, record };
});
function state(
  { customerId, grantId, revision }: Key,
  record: Omit<RecordRow, "fresh" | "draft">
): State {
  const key = { customerId, grantId, revision };
  const { phase, campaignId, budgetId, confirmedAt } = record;
  if (phase === "previewed" || phase === "creating" || phase === "uncertain") {
    return { ...key, phase };
  }
  if (!(campaignId && budgetId && confirmedAt)) {
    return { ...key, phase: "uncertain" };
  }
  if (phase !== "paused" && phase !== "enabled") {
    if (!record.changeId) {
      throw new Error("Missing Google campaign change ID");
    }
    return { ...key, phase, campaignId, budgetId, changeId: record.changeId };
  }
  return {
    ...key,
    phase,
    campaignId,
    budgetId,
    confirmedAt: confirmedAt.toISOString(),
  };
}
export const searchStatus = Effect.fnUntraced(function* (
  input: AdvertisingSession,
  key: Key
) {
  return state(key, (yield* loadDelivery(input, key)).record);
});

export const savedSearchPlan = Effect.fnUntraced(function* (
  key: Key,
  account: SavedAccount,
  raw: unknown,
  allowPast: boolean
) {
  const draft = yield* parseSearchDraft(raw);
  const plan = yield* (allowPast ? buildSearchPlan : searchCampaignPlan)(
    draft,
    account,
    grantBinding(account)
  );
  if (
    plan.preview.revision !== key.revision ||
    draft.grantId !== key.grantId ||
    draft.customerId !== key.customerId ||
    draft.currency !== account.currency
  ) {
    return yield* googleAdsFailure("conflict");
  }
  return plan;
});
const deliver = Effect.fnUntraced(function* (
  input: AdvertisingSession,
  key: Key,
  recover: boolean
) {
  const { account, record } = yield* loadDelivery(input, key);
  if (record.phase !== (recover ? "uncertain" : "previewed")) {
    return state(key, record);
  }
  if (!(recover || record.fresh)) {
    return yield* googleAdsFailure("conflict");
  }
  const plan = yield* savedSearchPlan(key, account, record.draft, recover);
  const { draft } = plan.preview;
  const credentials = yield* credentialsFor(input, account);
  const verified = yield* verifyGoogleAdsCustomer(credentials, account);
  yield* recheckAccount(input, account, verified);
  const sql = yield* SqlClient.SqlClient;
  if (!recover) {
    const claimed = yield* sql.withTransaction(
      Effect.gen(function* () {
        const active = yield* loadAccount(input, key, true);
        if (
          grantBinding(active) !== grantBinding(account) ||
          active.encryptedApp !== account.encryptedApp
        ) {
          return yield* googleAdsFailure("conflict");
        }
        return yield* sql`UPDATE google_ad_campaigns SET phase='creating',requested_by=${input.auth.userId},requested_at=clock_timestamp()
 WHERE workspace_id=${input.workspaceId} AND revision=${key.revision} AND grant_id=${key.grantId}
 AND customer_id=${key.customerId} AND phase='previewed' AND previewed_by=${input.auth.userId}
 AND validated_at>clock_timestamp()-interval '15 minutes' AND draft=${JSON.stringify(draft)}::jsonb RETURNING revision`;
      })
    );
    if (!claimed.length) {
      return yield* searchStatus(input, key);
    }
  }
  // The claim is durable before dispatch. Never repeat a mutation after a lost reply.
  let receipt =
    record.campaignId && record.budgetId
      ? { campaignId: record.campaignId, budgetId: record.budgetId }
      : undefined;
  if (!recover) {
    const sent = yield* sendPausedSearch(credentials, plan).pipe(Effect.option);
    if (Option.isSome(sent)) {
      receipt = sent.value;
      yield* sql`UPDATE google_ad_campaigns SET campaign_id=${receipt.campaignId},budget_id=${receipt.budgetId}
       WHERE workspace_id=${input.workspaceId} AND revision=${key.revision} AND phase IN ('creating','uncertain') AND campaign_id IS NULL`;
    }
  }
  const result =
    recover || receipt
      ? yield* confirmSearchConfiguration(credentials, plan, receipt).pipe(
          Effect.option
        )
      : Option.none();
  if (Option.isSome(result)) {
    yield* sql`UPDATE google_ad_campaigns SET phase='paused',campaign_id=${result.value.campaignId},budget_id=${result.value.budgetId},
 confirmed_at=clock_timestamp(),recovered_by=${recover ? input.auth.userId : null}
 WHERE workspace_id=${input.workspaceId} AND revision=${key.revision} AND phase IN ('creating','uncertain')
 AND (campaign_id IS NULL OR (campaign_id=${result.value.campaignId} AND budget_id=${result.value.budgetId}))`;
  } else {
    yield* sql`UPDATE google_ad_campaigns SET phase='uncertain' WHERE workspace_id=${input.workspaceId} AND revision=${key.revision} AND phase='creating'`;
  }
  return yield* searchStatus(input, key);
});
export const createPausedSearch = Effect.fnUntraced(function* (
  input: AdvertisingSession,
  key: Key & { action: "CREATE_PAUSED" }
) {
  if (key.action !== "CREATE_PAUSED") {
    return yield* googleAdsFailure("invalid");
  }
  return yield* deliver(input, key, false);
});
export const reconcileSearch = (input: AdvertisingSession, key: Key) =>
  deliver(input, key, true);

export const searchHistory = Effect.fnUntraced(function* (
  input: AdvertisingSession,
  selection: Omit<Key, "revision"> & { after?: string }
) {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql.withTransaction(
    Effect.gen(function* () {
      const { grantId, customerId } = yield* loadAccount(
        input,
        selection,
        true
      );
      const scope = sql`workspace_id=${input.workspaceId} AND grant_id=${grantId} AND customer_id=${customerId} AND requested_at IS NOT NULL`;
      const before =
        selection.after === undefined
          ? sql``
          : sql`AND (requested_at,revision)<(
 SELECT requested_at,revision FROM google_ad_campaigns WHERE ${scope} AND revision=${selection.after})`;
      const rows = yield* sql<
        Omit<RecordRow, "fresh" | "draft"> & {
          revision: string;
          requestedAt: Date;
          name: string;
        }
      >`
 SELECT revision,requested_at,draft->>'name' AS name,campaign_id,budget_id,confirmed_at,change_id,${effectivePhase(sql)}
 FROM google_ad_campaigns WHERE ${scope} ${before}
 ORDER BY requested_at DESC,revision DESC LIMIT 26`;
      return {
        entries: rows.slice(0, 25).map((row) => ({
          state: state({ grantId, customerId, revision: row.revision }, row),
          name: row.name,
          requestedAt: row.requestedAt.toISOString(),
        })),
        nextCursor: rows.length > 25 ? rows[24]!.revision : null,
      };
    })
  );
});
