import {
  type CreatePausedMetaCampaign,
  MetaCampaignDraft,
  type MetaCampaignKey,
  type MetaCampaignState,
  type MetaHistoryRequest,
} from "@delulu/contracts/meta-advertising";
import { Effect, Option, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { type AdvertisingSession, digest } from "./advertising-session";
import { campaignFields, metaError } from "./meta-advertising";
import { openMetaGrant } from "./meta-advertising-grants";

import { isUniqueViolation } from "./sql-errors";

type Key = typeof MetaCampaignKey.Type;
type State = typeof MetaCampaignState.Type;
type Draft = typeof MetaCampaignDraft.Type;
interface RecordRow {
  phase: State["phase"];
  campaignId: string | null;
  confirmedAt: Date | null;
  draft: unknown;
  fresh: boolean;
}

const plan = Effect.fnUntraced(function* (
  workspaceId: string,
  grant: { revisionId: string; currency: string; timeZone: string },
  request: unknown
) {
  const parsed = yield* Schema.decodeUnknownEffect(MetaCampaignDraft)(request, {
    onExcessProperty: "error",
  }).pipe(Effect.mapError(() => metaError("invalid")));
  const draft = {
    ...parsed,
    categories: [...parsed.categories].sort(),
    categoryCountries: [...parsed.categoryCountries].sort(),
  };
  if (grant.currency !== draft.currency) {
    return yield* metaError("invalid");
  }
  const fields = campaignFields(draft);
  const revision = yield* digest(
    JSON.stringify([
      "meta-campaign",
      1,
      workspaceId,
      grant.revisionId,
      draft.grantId,
      draft.accountId,
      grant.currency,
      grant.timeZone,
      fields,
    ])
  );
  return {
    draft,
    revision,
    timeZone: grant.timeZone,
    status: fields.status,
    buyingType: fields.buying_type,
    bidStrategy: fields.bid_strategy,
    validationOnly: true as const,
  };
});

export const previewMetaCampaign = Effect.fnUntraced(function* (
  input: AdvertisingSession,
  request: Draft
) {
  const { grant, reader, verify, recheck } = yield* openMetaGrant(
    input,
    request,
    "manage"
  );
  const preview = yield* plan(input.workspaceId, grant, request);
  yield* verify();
  yield* reader.validateCampaign(preview.draft);
  const sql = yield* SqlClient.SqlClient;
  yield* sql.withTransaction(
    Effect.gen(function* () {
      yield* recheck();
      const saved = yield* sql`INSERT INTO meta_ad_campaigns
      (workspace_id,revision,account_id,grant_id,draft,previewed_by)
      VALUES (${input.workspaceId},${preview.revision},${request.accountId},${request.grantId},${JSON.stringify(preview.draft)}::jsonb,${input.auth.userId})
      ON CONFLICT (workspace_id,revision) DO UPDATE SET validated_at=clock_timestamp(),previewed_by=excluded.previewed_by
      WHERE meta_ad_campaigns.phase='previewed' AND meta_ad_campaigns.draft=excluded.draft RETURNING revision`;
      if (!saved.length) {
        return yield* metaError("conflict");
      }
    })
  );
  return preview;
});

const effectivePhase = (sql: SqlClient.SqlClient) =>
  sql`CASE WHEN phase='creating' AND requested_at<=clock_timestamp()-interval '60 seconds' THEN 'uncertain' ELSE phase END AS phase`;
const load = Effect.fnUntraced(function* (
  input: AdvertisingSession,
  key: Key,
  lock = false
) {
  const session = yield* openMetaGrant(input, key, "manage");
  const sql = yield* SqlClient.SqlClient;
  const [record] = yield* sql<RecordRow>`SELECT draft,campaign_id,confirmed_at,
    previewed_by=${input.auth.userId} AND validated_at>clock_timestamp()-interval '15 minutes' AS fresh,
    ${effectivePhase(sql)}
    FROM meta_ad_campaigns WHERE workspace_id=${input.workspaceId} AND account_id=${key.accountId}
    AND grant_id=${key.grantId} AND revision=${key.revision} ${lock ? sql`FOR UPDATE` : sql``}`;
  if (!record) {
    return yield* metaError("denied");
  }
  return { ...session, record };
});

function state(
  { accountId, grantId, revision }: Key,
  row: Pick<RecordRow, "phase" | "campaignId" | "confirmedAt">
): State {
  const key = { accountId, grantId, revision };
  if (row.phase !== "paused") {
    return { ...key, phase: row.phase };
  }
  if (!(row.campaignId && row.confirmedAt)) {
    return { ...key, phase: "uncertain" };
  }
  return {
    ...key,
    phase: "paused",
    campaignId: row.campaignId,
    confirmedAt: row.confirmedAt.toISOString(),
  };
}

export const metaCampaignStatus = Effect.fnUntraced(function* (
  input: AdvertisingSession,
  key: Key
) {
  return state(key, (yield* load(input, key)).record);
});

const savedPlan = Effect.fnUntraced(function* (
  input: AdvertisingSession,
  key: Key,
  grant: { revisionId: string; currency: string; timeZone: string },
  record: RecordRow
) {
  const { draft, revision } = yield* plan(
    input.workspaceId,
    grant,
    record.draft
  );
  if (
    revision !== key.revision ||
    draft.accountId !== key.accountId ||
    draft.grantId !== key.grantId
  ) {
    return yield* metaError("conflict");
  }
  return { draft, revision };
});

export const pausedMetaCampaign = Effect.fnUntraced(function* (
  input: AdvertisingSession,
  key: Key,
  lock: boolean
) {
  const { record, grant, verify, reader, recheck } = yield* load(
    input,
    key,
    lock
  );
  if (record.phase !== "paused" || !record.campaignId) {
    return yield* metaError("conflict");
  }
  const { draft } = yield* savedPlan(input, key, grant, record);
  return {
    draft,
    timeZone: grant.timeZone,
    campaignId: record.campaignId,
    reader,
    verify,
    recheck,
  };
});

// The only recovery operation is a read of the ID received at creation.
// Never treat a matching campaign name as proof of ownership.
export const reconcileMetaCampaign = Effect.fnUntraced(function* (
  input: AdvertisingSession,
  key: Key
) {
  const { grant, reader, verify, recheck, record } = yield* load(input, key);
  if (record.phase !== "uncertain" || !record.campaignId) {
    return state(key, record);
  }
  const { draft, revision } = yield* savedPlan(input, key, grant, record);
  yield* verify();
  const confirmed = yield* reader
    .confirmPausedCampaign(draft, record.campaignId)
    .pipe(Effect.option);
  yield* recheck();
  if (Option.isSome(confirmed)) {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`UPDATE meta_ad_campaigns SET phase='paused',confirmed_at=clock_timestamp()
     WHERE workspace_id=${input.workspaceId} AND revision=${revision} AND campaign_id=${record.campaignId} AND phase='uncertain'`;
  }
  return yield* metaCampaignStatus(input, key);
});

export const createPausedMetaCampaign = Effect.fnUntraced(function* (
  input: AdvertisingSession,
  request: typeof CreatePausedMetaCampaign.Type
) {
  const { grant, reader, verify, recheck, record } = yield* load(
    input,
    request
  );
  const { draft, revision } = yield* plan(
    input.workspaceId,
    grant,
    request.draft
  );
  if (
    request.action !== "CREATE_PAUSED" ||
    revision !== request.revision ||
    draft.accountId !== request.accountId ||
    draft.grantId !== request.grantId
  ) {
    return yield* metaError("conflict");
  }
  if (record.phase !== "previewed") {
    return state(request, record);
  }
  if (!record.fresh) {
    return yield* metaError("conflict");
  }
  yield* verify();
  const sql = yield* SqlClient.SqlClient;
  const claimed = yield* sql
    .withTransaction(
      Effect.gen(function* () {
        yield* recheck();
        return yield* sql`UPDATE meta_ad_campaigns SET phase='creating',requested_at=clock_timestamp()
      WHERE workspace_id=${input.workspaceId} AND revision=${revision} AND phase='previewed'
      AND account_id=${draft.accountId} AND grant_id=${draft.grantId}
      AND previewed_by=${input.auth.userId} AND validated_at>clock_timestamp()-interval '15 minutes'
      AND draft=${JSON.stringify(draft)}::jsonb RETURNING revision`;
      })
    )
    .pipe(
      Effect.catchIf(isUniqueViolation, () =>
        Effect.fail(metaError("conflict"))
      )
    );
  if (!claimed.length) {
    const current = yield* metaCampaignStatus(input, request);
    if (current.phase === "previewed") {
      return yield* metaError("conflict");
    }
    return current;
  }
  const receipt = yield* reader.createPausedCampaign(draft).pipe(Effect.option);
  yield* sql`UPDATE meta_ad_campaigns SET phase='uncertain',campaign_id=${Option.getOrNull(receipt)}
    WHERE workspace_id=${input.workspaceId} AND revision=${revision} AND phase='creating'`;
  return yield* reconcileMetaCampaign(input, request);
});

export const metaCampaignHistory = Effect.fnUntraced(function* (
  input: AdvertisingSession,
  request: typeof MetaHistoryRequest.Type
) {
  const { recheck } = yield* openMetaGrant(input, request, "manage");
  const sql = yield* SqlClient.SqlClient;
  const { accountId, grantId, after } = request;
  const scope = sql`workspace_id=${input.workspaceId} AND account_id=${accountId}
   AND grant_id=${grantId} AND requested_at IS NOT NULL`;
  const rows = yield* sql<
    Pick<RecordRow, "phase" | "campaignId" | "confirmedAt"> & {
      revision: string;
      requestedAt: Date;
      name: string;
      currency: string;
      lifetimeBudgetMinor: string;
    }
  >`SELECT revision,requested_at,campaign_id,confirmed_at,${effectivePhase(sql)},
    draft->>'name' AS name, draft->>'currency' AS currency, draft->>'lifetimeBudgetMinor' AS lifetime_budget_minor
    FROM meta_ad_campaigns WHERE ${scope}
    ${after ? sql`AND (requested_at,revision)<(SELECT requested_at,revision FROM meta_ad_campaigns WHERE ${scope} AND revision=${after})` : sql``}
    ORDER BY requested_at DESC,revision DESC LIMIT 26`;
  yield* recheck();
  return {
    items: rows.slice(0, 25).map((row) => ({
      state: state({ accountId, grantId, revision: row.revision }, row),
      name: row.name,
      currency: row.currency,
      lifetimeBudgetMinor: row.lifetimeBudgetMinor,
      requestedAt: row.requestedAt.toISOString(),
    })),
    nextCursor: rows.length > 25 ? rows[24]!.revision : null,
  };
});
