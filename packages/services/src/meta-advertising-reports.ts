import {
  MetaCreativeRequest,
  type MetaReportPage,
  MetaReportRequest,
} from "@delulu/contracts/meta-advertising";
import { Effect, Schema } from "effect";
import { digest } from "./advertising-session";
import { metaError, nextMetaPage } from "./meta-advertising";
import {
  type MetaSession,
  readMetaCursor,
  seal,
} from "./meta-advertising-attempt-store";
import { openMetaGrant } from "./meta-advertising-grants";

type Query = typeof MetaReportRequest.Type | typeof MetaCreativeRequest.Type;
type Row = (typeof MetaReportPage.Type)["rows"][number];

const openReport = Effect.fnUntraced(function* (
  input: MetaSession,
  query: Query
) {
  const { accountId, grantId } = query;
  const { grant, reader, verify, recheck } = yield* openMetaGrant(
    input,
    query,
    "report"
  );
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
  const account = yield* verify();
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
