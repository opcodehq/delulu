import {
  MetaCreativeRequest,
  type MetaReportPage,
  MetaReportRequest,
} from "@delulu/contracts/meta-advertising";
import { Effect, Redacted, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { digest } from "./advertising-session";
import { metaAccounts, metaError, nextMetaPage } from "./meta-advertising";
import {
  authorizeMeta,
  type MetaSession,
  pinnedApp,
  readMetaCursor,
  seal,
  unseal,
} from "./meta-advertising-attempt-store";

type Query = typeof MetaReportRequest.Type | typeof MetaCreativeRequest.Type;
type Row = (typeof MetaReportPage.Type)["rows"][number];

const loadGrant = Effect.fnUntraced(function* (
  input: MetaSession,
  query: Query
) {
  const sql = yield* SqlClient.SqlClient;
  const { workspaceId } = input;
  return yield* sql.withTransaction(
    Effect.gen(function* () {
      yield* authorizeMeta(input, true);
      const [row] = yield* sql<{
        revisionId: string;
        appId: string;
        redirectUri: string;
        encryptedSecret: string;
        encryptedToken: string;
        subject: string;
        expiresAt: Date;
        currency: string;
        timeZone: string;
      }>`SELECT g.revision_id,r.app_id,r.redirect_uri,r.encrypted_secret,
 g.encrypted_token,g.subject,g.expires_at,a.currency,a.time_zone
 FROM meta_ad_accounts a
 JOIN meta_ad_grants g ON g.workspace_id=a.workspace_id AND g.id=a.grant_id
 JOIN meta_ad_app_revisions r ON r.workspace_id=g.workspace_id AND r.id=g.revision_id
 WHERE a.workspace_id=${workspaceId} AND a.account_id=${query.accountId} AND g.id=${query.grantId}
 AND r.revoked_at IS NULL AND g.encrypted_token IS NOT NULL AND g.expires_at>clock_timestamp()
 FOR SHARE OF a,g,r`;
      if (!row) {
        return yield* metaError("denied");
      }
      return row;
    })
  );
});

const openReport = Effect.fnUntraced(function* (
  input: MetaSession,
  query: Query
) {
  const { accountId, grantId } = query;
  const grant = yield* loadGrant(input, query);
  const { currency, timeZone } = grant;
  const value = yield* unseal(grant.encryptedToken);
  const bound = Schema.Struct({
    provider: Schema.Literal("meta"),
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
  const key = yield* digest(
    JSON.stringify([
      "meta-insights",
      input.workspaceId,
      input.auth.userId,
      accountId,
      grantId,
      grant.encryptedToken,
      ...("level" in query
        ? [query.level, query.since, query.until]
        : ["creatives"]),
    ])
  );
  const after = yield* readMetaCursor(key, query.cursor);
  const reader = yield* metaAccounts(
    yield* pinnedApp(input.workspaceId, grant),
    Redacted.make(value.token)
  );
  // Never hold SQL locks across provider calls or send a report after a disconnect.
  const recheck = Effect.fnUntraced(function* () {
    const current = yield* loadGrant(input, query);
    if (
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
  const account = yield* reader.verify(accountId);
  if (account.currency !== currency || account.timeZone !== timeZone) {
    return yield* metaError("conflict");
  }
  yield* recheck();
  return { reader, account, after, key, recheck };
});

export const metaAdCreatives = Effect.fn("MetaAds.creatives")(function* (
  input: MetaSession,
  query: typeof MetaCreativeRequest.Type
) {
  if ("level" in query || !Schema.is(MetaCreativeRequest)(query)) {
    return yield* metaError("invalid");
  }
  const { reader, after, key, recheck } = yield* openReport(input, query);
  const result = yield* reader.creatives(query.accountId, after);
  const next = yield* nextMetaPage(result.paging, after);
  const seen = new Set<string>();
  const creatives = [];
  for (const item of result.data) {
    if ("act_" + item.account_id !== query.accountId || seen.has(item.id)) {
      return yield* metaError("invalid");
    }
    seen.add(item.id);
    creatives.push({
      id: item.id,
      name: item.name ?? null,
      status: item.status ?? null,
      objectType: item.object_type ?? null,
    });
  }
  const nextCursor = next ? yield* seal({ key, after: next }) : null;
  yield* recheck();
  return {
    accountId: query.accountId,
    creatives,
    nextCursor,
    fetchedAt: new Date().toISOString(),
  };
});

export const metaAdsReport = Effect.fn("MetaAds.report")(function* (
  input: MetaSession,
  query: typeof MetaReportRequest.Type
) {
  if (!Schema.is(MetaReportRequest)(query)) {
    return yield* metaError("invalid");
  }
  const { accountId, level, since, until } = query;
  const { reader, account, after, key, recheck } = yield* openReport(
    input,
    query
  );
  const { currency, timeZone } = account;
  const result = yield* reader.insights(query, after);
  const next = yield* nextMetaPage(result.paging, after);
  if (level === "account" && next) {
    return yield* metaError("invalid");
  }
  const rows: Row[] = [];
  const seen = new Set<string>();
  for (const item of result.data) {
    const id = level === "account" ? accountId : item[`${level}_id`];
    const name = level === "account" ? account.name : item[`${level}_name`];
    if (
      !id ||
      seen.has(id) ||
      "act_" + item.account_id !== accountId ||
      item.account_currency !== currency ||
      item.date_start !== since ||
      item.date_stop !== until ||
      Boolean(item.campaign_id) !== (level !== "account") ||
      Boolean(item.adset_id) !== (level === "adset" || level === "ad") ||
      Boolean(item.ad_id) !== (level === "ad")
    ) {
      return yield* metaError("invalid");
    }
    seen.add(id);
    rows.push({
      id,
      name: name ?? null,
      campaignId: item.campaign_id ?? null,
      adSetId: item.adset_id ?? null,
      spend: item.spend ?? null,
      impressions: item.impressions ?? null,
      clicks: item.clicks ?? null,
      attributionSetting: item.attribution_setting ?? null,
    });
  }
  const nextCursor = next ? yield* seal({ key, after: next }) : null;
  yield* recheck();
  return {
    accountId,
    level,
    since,
    until,
    currency,
    timeZone,
    rows,
    nextCursor,
    fetchedAt: new Date().toISOString(),
  };
});
