import {
  MetaInventoryRequest,
  type MetaReportPage,
  MetaReportRequest,
} from "@delulu/contracts/meta-advertising";
import { Effect, Schema } from "effect";
import { digest } from "./advertising-session";
import { type MetaCreative, metaError, nextMetaPage } from "./meta-advertising";
import {
  type MetaSession,
  readMetaCursor,
  seal,
} from "./meta-advertising-attempt-store";
import { openMetaGrant } from "./meta-advertising-grants";

type InventoryKind = "campaigns" | "ads" | "adsets" | "creatives";
type Query = typeof MetaReportRequest.Type | typeof MetaInventoryRequest.Type;
type Row = (typeof MetaReportPage.Type)["rows"][number];

const openReport = Effect.fnUntraced(function* (
  input: MetaSession,
  query: Query,
  inventory?: InventoryKind | "pixels"
) {
  const { accountId, grantId } = query;
  const { grant, reader, verify, recheck } = yield* openMetaGrant(
    input,
    query,
    inventory === "pixels" ? "manage" : "report"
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
        ? [
            query.breakdown ? "daily-actions" : "actions",
            query.level,
            query.since,
            query.until,
          ]
        : [inventory]),
    ])
  );
  const after = yield* readMetaCursor(key, query.cursor);
  const account = yield* verify();
  return { reader, account, after, key, recheck };
});

export const metaAdPixels = Effect.fnUntraced(function* (
  input: MetaSession,
  query: typeof MetaInventoryRequest.Type
) {
  if ("level" in query || !Schema.is(MetaInventoryRequest)(query)) {
    return yield* metaError("invalid");
  }
  const { reader, after, key, recheck } = yield* openReport(
    input,
    query,
    "pixels"
  );
  const result = yield* reader.pixels(query.accountId, after);
  const next = yield* nextMetaPage(result.paging, after);
  const seen = new Set<string>();
  const pixels = [];
  for (const item of result.data) {
    if (seen.has(item.id)) {
      return yield* metaError("invalid");
    }
    seen.add(item.id);
    if (!item.is_unavailable) {
      pixels.push({ id: item.id, name: item.name ?? null });
    }
  }
  const nextCursor = next ? yield* seal({ key, after: next }) : null;
  yield* recheck();
  return {
    accountId: query.accountId,
    pixels,
    nextCursor,
    fetchedAt: new Date().toISOString(),
  };
});

const inventory = Effect.fnUntraced(function* (
  input: MetaSession,
  query: typeof MetaInventoryRequest.Type,
  kind: InventoryKind
) {
  if ("level" in query || !Schema.is(MetaInventoryRequest)(query)) {
    return yield* metaError("invalid");
  }
  const { reader, account, after, key, recheck } = yield* openReport(
    input,
    query,
    kind
  );
  const result =
    kind === "campaigns"
      ? { kind, ...(yield* reader.campaigns(query.accountId, after)) }
      : kind === "ads"
        ? { kind, ...(yield* reader.ads(query.accountId, after)) }
        : kind === "creatives"
          ? { kind, ...(yield* reader.creatives(query.accountId, after)) }
          : { kind, ...(yield* reader.adSets(query.accountId, after)) };
  const next = yield* nextMetaPage(result.paging, after);
  const seen = new Set<string>();
  for (const item of result.data) {
    if ("act_" + item.account_id !== query.accountId || seen.has(item.id)) {
      return yield* metaError("invalid");
    }
    seen.add(item.id);
  }
  const nextCursor = next ? yield* seal({ key, after: next }) : null;
  yield* recheck();
  return {
    result,
    currency: account.currency,
    page: {
      accountId: query.accountId,
      nextCursor,
      fetchedAt: new Date().toISOString(),
    },
  };
});

function creativeSummary(item: MetaCreative) {
  return {
    id: item.id,
    name: item.name ?? null,
    status: item.status ?? null,
    objectType: item.object_type ?? null,
  };
}

export const metaAdInventory = Effect.fn("MetaAds.ads")(function* (
  input: MetaSession,
  query: typeof MetaInventoryRequest.Type
) {
  const { result, page } = yield* inventory(input, query, "ads");
  if (
    result.kind !== "ads" ||
    result.data.some(
      (item) => item.creative && item.creative.account_id !== item.account_id
    )
  ) {
    return yield* metaError("invalid");
  }
  return {
    ...page,
    ads: result.data.map((item) => ({
      id: item.id,
      name: item.name ?? null,
      campaignId: item.campaign_id,
      adSetId: item.adset_id,
      status: item.status,
      effectiveStatus: item.effective_status,
      creative: item.creative ? creativeSummary(item.creative) : null,
    })),
  };
});

export const metaAdCreatives = Effect.fn("MetaAds.creatives")(function* (
  input: MetaSession,
  query: typeof MetaInventoryRequest.Type
) {
  const { result, page } = yield* inventory(input, query, "creatives");
  if (result.kind !== "creatives") {
    return yield* metaError("invalid");
  }
  return {
    ...page,
    creatives: result.data.map(creativeSummary),
  };
});

export const metaCampaignInventory = Effect.fn("MetaAds.campaigns")(function* (
  input: MetaSession,
  query: typeof MetaInventoryRequest.Type
) {
  const { result, page, currency } = yield* inventory(
    input,
    query,
    "campaigns"
  );
  if (result.kind !== "campaigns") {
    return yield* metaError("invalid");
  }
  return {
    ...page,
    currency,
    campaigns: result.data.map((item) => ({
      id: item.id,
      name: item.name ?? null,
      status: item.status,
      effectiveStatus: item.effective_status,
      dailyBudgetMinor: item.daily_budget ?? null,
      lifetimeBudgetMinor: item.lifetime_budget ?? null,
      objective: item.objective ?? null,
      buyingType: item.buying_type ?? null,
      bidStrategy: item.bid_strategy ?? null,
    })),
  };
});
export const metaAdSets = Effect.fn("MetaAds.adSets")(function* (
  input: MetaSession,
  query: typeof MetaInventoryRequest.Type
) {
  const { result, page, currency } = yield* inventory(input, query, "adsets");
  if (result.kind !== "adsets") {
    return yield* metaError("invalid");
  }
  return {
    ...page,
    currency,
    adSets: result.data.map((item) => ({
      id: item.id,
      campaignId: item.campaign_id,
      name: item.name ?? null,
      status: item.status,
      effectiveStatus: item.effective_status,
      dailyBudgetMinor: item.daily_budget ?? null,
      lifetimeBudgetMinor: item.lifetime_budget ?? null,
      optimizationGoal: item.optimization_goal ?? null,
      billingEvent: item.billing_event ?? null,
      countries: item.targeting?.geo_locations?.countries ?? null,
      publisherPlatforms: item.targeting?.publisher_platforms ?? null,
    })),
  };
});

type ActionStats =
  | readonly { action_type: string; value: string }[]
  | null
  | undefined;
function pairActions(actions: ActionStats, values: ActionStats) {
  if (!(actions || values)) {
    return null;
  }
  const counts = new Map(
    actions?.map((item) => [item.action_type, item.value])
  );
  const amounts = new Map(
    values?.map((item) => [item.action_type, item.value])
  );
  // These lists can differ in order and membership. Never sum overlapping action types.
  return Array.from(new Set([...counts.keys(), ...amounts.keys()]), (type) => ({
    type,
    count: counts.get(type) ?? null,
    value: amounts.get(type) ?? null,
  }));
}

export const metaAdsReport = Effect.fn("MetaAds.report")(function* (
  input: MetaSession,
  query: typeof MetaReportRequest.Type
) {
  if (!Schema.is(MetaReportRequest)(query)) {
    return yield* metaError("invalid");
  }
  const { accountId, level, since, until, breakdown } = query;
  const { reader, account, after, key, recheck } = yield* openReport(
    input,
    query
  );
  const { currency, timeZone } = account;
  const result = yield* reader.insights(query, after);
  const next = yield* nextMetaPage(result.paging, after);
  if (level === "account" && !breakdown && next) {
    return yield* metaError("invalid");
  }
  const rows: Row[] = [];
  const seen = new Set<string>();
  for (const item of result.data) {
    const id = level === "account" ? accountId : item[`${level}_id`];
    const name = level === "account" ? account.name : item[`${level}_name`];
    const key = item.date_start + "/" + id;
    const validPeriod = breakdown
      ? item.date_start === item.date_stop &&
        item.date_start >= since &&
        item.date_stop <= until
      : item.date_start === since && item.date_stop === until;
    if (
      !id ||
      seen.has(key) ||
      "act_" + item.account_id !== accountId ||
      item.account_currency !== currency ||
      !validPeriod ||
      Boolean(item.campaign_id) !== (level !== "account") ||
      Boolean(item.adset_id) !== (level === "adset" || level === "ad") ||
      Boolean(item.ad_id) !== (level === "ad")
    ) {
      return yield* metaError("invalid");
    }
    seen.add(key);
    rows.push({
      ...(breakdown ? { date: item.date_start } : {}),
      id,
      name: name ?? null,
      campaignId: item.campaign_id ?? null,
      adSetId: item.adset_id ?? null,
      spend: item.spend ?? null,
      impressions: item.impressions ?? null,
      clicks: item.clicks ?? null,
      attributionSetting: item.attribution_setting ?? null,
      actions: pairActions(item.actions, item.action_values),
    });
  }
  const nextCursor = next ? yield* seal({ key, after: next }) : null;
  yield* recheck();
  return {
    accountId,
    ...(breakdown ? { breakdown } : {}),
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
