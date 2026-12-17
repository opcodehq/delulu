import { AdvertisingDay } from "@delulu/core/domain/advertising";
import { Effect, Redacted, Schema } from "effect";
import { advertisingJson } from "./advertising-http";

const apiBase = "https://ads-api.x.com/12";
const pageSize = 200;

export const XAdAccountId = Schema.String.check(
  Schema.isPattern(/^[a-z0-9]{1,32}$/)
);
const currencyCode = Schema.String.check(Schema.isPattern(/^[A-Z]{3}$/));
const cursorSchema = Schema.String.check(Schema.isPattern(/^[!-~]{1,4096}$/));
const optionalCursor = Schema.optional(Schema.NullOr(cursorSchema));
const optionalText = Schema.optional(Schema.NullOr(Schema.String));
const optionalMicros = Schema.optional(
  Schema.NullOr(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)))
);

const accountPage = Schema.Struct({
  data: Schema.Array(
    Schema.Struct({
      id: XAdAccountId,
      name: Schema.String.check(Schema.isMaxLength(512)),
      currency: currencyCode,
      timezone: Schema.NonEmptyString.check(Schema.isMaxLength(128)),
      approval_status: Schema.NonEmptyString,
      deleted: Schema.optional(Schema.Boolean),
    })
  ).check(Schema.isMaxLength(pageSize)),
  next_cursor: optionalCursor,
});

const campaignPage = Schema.Struct({
  data: Schema.Array(
    Schema.Struct({
      id: XAdAccountId,
      name: Schema.String.check(Schema.isMaxLength(512)),
      currency: currencyCode,
      entity_status: Schema.NonEmptyString,
      daily_budget_amount_local_micro: optionalMicros,
      total_budget_amount_local_micro: optionalMicros,
    })
  ).check(Schema.isMaxLength(pageSize)),
  next_cursor: optionalCursor,
});

const lineItemPage = Schema.Struct({
  data: Schema.Array(
    Schema.Struct({
      id: XAdAccountId,
      campaign_id: XAdAccountId,
      name: Schema.String.check(Schema.isMaxLength(512)),
      entity_status: Schema.NonEmptyString,
      objective: optionalText,
      bid_amount_local_micro: optionalMicros,
    })
  ).check(Schema.isMaxLength(pageSize)),
  next_cursor: optionalCursor,
});

const metricArray = Schema.optional(
  Schema.NullOr(
    Schema.Array(
      Schema.NullOr(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)))
    )
  )
);

const statsResponse = Schema.Struct({
  data: Schema.Array(
    Schema.Struct({
      id: XAdAccountId,
      id_data: Schema.Array(
        Schema.Struct({
          metrics: Schema.Struct({
            impressions: metricArray,
            clicks: metricArray,
            billed_charge_local_micro: metricArray,
          }),
        })
      ).check(Schema.isMaxLength(1)),
    })
  ).check(Schema.isMaxLength(20)),
});

const reportInputSchema = Schema.Struct({
  accountId: XAdAccountId,
  currency: currencyCode,
  entity: Schema.Literals(["ACCOUNT", "CAMPAIGN", "LINE_ITEM"]),
  entityIds: Schema.Array(XAdAccountId).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(20)
  ),
  since: AdvertisingDay,
  until: AdvertisingDay,
});

function headers(token: Redacted.Redacted<string>) {
  return {
    Authorization: `Bearer ${Redacted.value(token)}`,
  };
}

function enumerateDays(since: string, until: string) {
  const days: string[] = [];
  const start = Date.parse(`${since}T00:00:00Z`);
  const end = Date.parse(`${until}T00:00:00Z`);
  for (let t = start; t <= end; t += 86_400_000) {
    days.push(new Date(t).toISOString().slice(0, 10));
  }
  return days;
}

export const listXAdAccounts = Effect.fn("XAds.listAccounts")(function* (
  token: Redacted.Redacted<string>,
  cursor?: string
) {
  if (
    !Redacted.value(token).trim() ||
    (cursor !== undefined && !Schema.is(cursorSchema)(cursor))
  ) {
    return yield* Effect.fail("invalid" as const);
  }
  const url = new URL(`${apiBase}/accounts`);
  url.searchParams.set("count", String(pageSize));
  if (cursor) {
    url.searchParams.set("cursor", cursor);
  }
  const page = yield* advertisingJson(
    url,
    { method: "GET", headers: headers(token) },
    accountPage,
    1_000_000,
    "invalid"
  );
  const seen = new Set<string>();
  const items = [];
  for (const row of page.data) {
    if (seen.has(row.id)) {
      return yield* Effect.fail("invalid" as const);
    }
    seen.add(row.id);
    items.push({
      id: row.id,
      name: row.name,
      currency: row.currency,
      timeZone: row.timezone,
      approvalStatus: row.approval_status,
      deleted: row.deleted ?? false,
    });
  }
  return { items, nextCursor: page.next_cursor ?? null };
});

export const listXCampaigns = Effect.fn("XAds.listCampaigns")(function* (
  token: Redacted.Redacted<string>,
  accountId: string,
  cursor?: string
) {
  if (
    !(Redacted.value(token).trim() && Schema.is(XAdAccountId)(accountId)) ||
    (cursor !== undefined && !Schema.is(cursorSchema)(cursor))
  ) {
    return yield* Effect.fail("invalid" as const);
  }
  const url = new URL(`${apiBase}/accounts/${accountId}/campaigns`);
  url.searchParams.set("count", String(pageSize));
  if (cursor) {
    url.searchParams.set("cursor", cursor);
  }
  const page = yield* advertisingJson(
    url,
    { method: "GET", headers: headers(token) },
    campaignPage,
    1_000_000,
    "invalid"
  );
  const seen = new Set<string>();
  const items = [];
  for (const row of page.data) {
    if (seen.has(row.id)) {
      return yield* Effect.fail("invalid" as const);
    }
    seen.add(row.id);
    items.push({
      id: row.id,
      accountId,
      name: row.name,
      currency: row.currency,
      status: row.entity_status,
      dailyBudgetMicros: row.daily_budget_amount_local_micro ?? null,
      totalBudgetMicros: row.total_budget_amount_local_micro ?? null,
    });
  }
  return { items, nextCursor: page.next_cursor ?? null };
});

export const listXLineItems = Effect.fn("XAds.listLineItems")(function* (
  token: Redacted.Redacted<string>,
  accountId: string,
  options: { readonly campaignId?: string; readonly cursor?: string } = {}
) {
  if (
    !(Redacted.value(token).trim() && Schema.is(XAdAccountId)(accountId)) ||
    (options.campaignId !== undefined &&
      !Schema.is(XAdAccountId)(options.campaignId)) ||
    (options.cursor !== undefined && !Schema.is(cursorSchema)(options.cursor))
  ) {
    return yield* Effect.fail("invalid" as const);
  }
  const url = new URL(`${apiBase}/accounts/${accountId}/line_items`);
  url.searchParams.set("count", String(pageSize));
  if (options.campaignId) {
    url.searchParams.set("campaign_ids", options.campaignId);
  }
  if (options.cursor) {
    url.searchParams.set("cursor", options.cursor);
  }
  const page = yield* advertisingJson(
    url,
    { method: "GET", headers: headers(token) },
    lineItemPage,
    1_000_000,
    "invalid"
  );
  const seen = new Set<string>();
  const items = [];
  for (const row of page.data) {
    if (
      (options.campaignId && row.campaign_id !== options.campaignId) ||
      seen.has(row.id)
    ) {
      return yield* Effect.fail("invalid" as const);
    }
    seen.add(row.id);
    items.push({
      id: row.id,
      accountId,
      campaignId: row.campaign_id,
      name: row.name,
      status: row.entity_status,
      objective: row.objective ?? null,
      bidAmountMicros: row.bid_amount_local_micro ?? null,
    });
  }
  return { items, nextCursor: page.next_cursor ?? null };
});

export const xAdsReport = Effect.fn("XAds.report")(function* (
  token: Redacted.Redacted<string>,
  input: typeof reportInputSchema.Type
) {
  if (
    !Schema.is(reportInputSchema)(input) ||
    input.since > input.until ||
    Date.parse(input.until) - Date.parse(input.since) > 45 * 86_400_000 ||
    !Redacted.value(token).trim() ||
    (input.entity === "ACCOUNT" &&
      (input.entityIds.length !== 1 || input.entityIds[0] !== input.accountId))
  ) {
    return yield* Effect.fail("invalid" as const);
  }
  const { accountId, currency, entity, entityIds, since, until } = input;
  const days = enumerateDays(since, until);
  const nextDayIso = new Date(
    Date.parse(`${until}T00:00:00Z`) + 86_400_000
  ).toISOString();
  const url = new URL(`${apiBase}/stats/accounts/${accountId}`);
  url.searchParams.set("entity", entity);
  url.searchParams.set("entity_ids", entityIds.join(","));
  url.searchParams.set("start_time", `${since}T00:00:00Z`);
  url.searchParams.set("end_time", nextDayIso);
  url.searchParams.set("granularity", "DAY");
  url.searchParams.set("placement", "ALL_ON_TWITTER");
  url.searchParams.set("metric_groups", "ENGAGEMENT,BILLING");

  const result = yield* advertisingJson(
    url,
    { method: "GET", headers: headers(token) },
    statsResponse,
    4_000_000,
    "invalid"
  );
  const allowed = new Set(entityIds);
  const seen = new Set<string>();
  const rows = [];
  for (const entry of result.data) {
    if (!allowed.has(entry.id) || seen.has(entry.id)) {
      return yield* Effect.fail("invalid" as const);
    }
    seen.add(entry.id);
    const metrics = entry.id_data[0]?.metrics;
    const impressions = metrics?.impressions ?? null;
    const clicks = metrics?.clicks ?? null;
    const spend = metrics?.billed_charge_local_micro ?? null;
    for (const series of [impressions, clicks, spend]) {
      if (series && series.length !== days.length) {
        return yield* Effect.fail("invalid" as const);
      }
    }
    for (let i = 0; i < days.length; i++) {
      rows.push({
        id: entry.id,
        date: days[i]!,
        impressions: String(impressions?.[i] ?? 0),
        clicks: String(clicks?.[i] ?? 0),
        spendMicros: String(spend?.[i] ?? 0),
      });
    }
  }
  return { accountId, currency, entity, since, until, rows };
});
