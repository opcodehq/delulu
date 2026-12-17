import { AdvertisingDay } from "@delulu/core/domain/advertising";
import { Effect, Redacted, Schema } from "effect";
import { advertisingJson } from "./advertising-http";

const apiBase = "https://api.pinterest.com/v5";
const pageSize = 100;

export const PinterestAdAccountId = Schema.String.check(
  Schema.isPattern(/^[1-9][0-9]{0,19}$/)
);
const currencyCode = Schema.String.check(Schema.isPattern(/^[A-Z]{3}$/));
const bookmarkSchema = Schema.String.check(Schema.isPattern(/^[!-~]{1,4096}$/));
const optionalBookmark = Schema.optional(Schema.NullOr(bookmarkSchema));
const optionalText = Schema.optional(Schema.NullOr(Schema.String));
const optionalNonNegInt = Schema.optional(
  Schema.NullOr(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)))
);

const adAccountPage = Schema.Struct({
  items: Schema.Array(
    Schema.Struct({
      id: PinterestAdAccountId,
      name: Schema.String.check(Schema.isMaxLength(512)),
      currency: currencyCode,
      country: optionalText,
    })
  ).check(Schema.isMaxLength(pageSize)),
  bookmark: optionalBookmark,
});

const campaignPage = Schema.Struct({
  items: Schema.Array(
    Schema.Struct({
      id: PinterestAdAccountId,
      ad_account_id: PinterestAdAccountId,
      name: Schema.String.check(Schema.isMaxLength(512)),
      status: Schema.NonEmptyString,
      objective_type: optionalText,
      daily_spend_cap: optionalNonNegInt,
      lifetime_spend_cap: optionalNonNegInt,
    })
  ).check(Schema.isMaxLength(pageSize)),
  bookmark: optionalBookmark,
});

const adGroupPage = Schema.Struct({
  items: Schema.Array(
    Schema.Struct({
      id: PinterestAdAccountId,
      ad_account_id: PinterestAdAccountId,
      campaign_id: PinterestAdAccountId,
      name: Schema.String.check(Schema.isMaxLength(512)),
      status: Schema.NonEmptyString,
      budget_in_micro_currency: optionalNonNegInt,
      billable_event: optionalText,
    })
  ).check(Schema.isMaxLength(pageSize)),
  bookmark: optionalBookmark,
});

const adPage = Schema.Struct({
  items: Schema.Array(
    Schema.Struct({
      id: PinterestAdAccountId,
      ad_account_id: PinterestAdAccountId,
      campaign_id: PinterestAdAccountId,
      ad_group_id: PinterestAdAccountId,
      name: optionalText,
      status: Schema.NonEmptyString,
      creative_type: optionalText,
    })
  ).check(Schema.isMaxLength(pageSize)),
  bookmark: optionalBookmark,
});

const analyticsRow = Schema.Struct({
  DATE: AdvertisingDay,
  CAMPAIGN_ID: Schema.optional(PinterestAdAccountId),
  SPEND_IN_MICRO_DOLLAR: Schema.optional(
    Schema.Number.check(Schema.isGreaterThanOrEqualTo(0))
  ),
  IMPRESSION_1: Schema.optional(
    Schema.Number.check(Schema.isGreaterThanOrEqualTo(0))
  ),
  CLICKTHROUGH_1: Schema.optional(
    Schema.Number.check(Schema.isGreaterThanOrEqualTo(0))
  ),
});

const analyticsResponse = Schema.Array(analyticsRow).check(
  Schema.isMaxLength(15_000)
);

const reportInputSchema = Schema.Struct({
  adAccountId: PinterestAdAccountId,
  currency: currencyCode,
  level: Schema.Literals(["account", "campaign"]),
  campaignIds: Schema.optional(
    Schema.Array(PinterestAdAccountId).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(100)
    )
  ),
  since: AdvertisingDay,
  until: AdvertisingDay,
});

function headers(token: Redacted.Redacted<string>) {
  return {
    Authorization: `Bearer ${Redacted.value(token)}`,
  };
}

export const listPinterestAdAccounts = Effect.fn("PinterestAds.listAccounts")(
  function* (token: Redacted.Redacted<string>, bookmark?: string) {
    if (
      !Redacted.value(token).trim() ||
      (bookmark !== undefined && !Schema.is(bookmarkSchema)(bookmark))
    ) {
      return yield* Effect.fail("invalid" as const);
    }
    const url = new URL(`${apiBase}/ad_accounts`);
    url.searchParams.set("page_size", String(pageSize));
    if (bookmark) {
      url.searchParams.set("bookmark", bookmark);
    }
    const page = yield* advertisingJson(
      url,
      { method: "GET", headers: headers(token) },
      adAccountPage,
      1_000_000,
      "invalid"
    );
    const seen = new Set<string>();
    const items = [];
    for (const row of page.items) {
      if (seen.has(row.id)) {
        return yield* Effect.fail("invalid" as const);
      }
      seen.add(row.id);
      items.push({
        id: row.id,
        name: row.name,
        currency: row.currency,
        country: row.country ?? null,
      });
    }
    return { items, bookmark: page.bookmark ?? null };
  }
);

export const listPinterestCampaigns = Effect.fn("PinterestAds.listCampaigns")(
  function* (
    token: Redacted.Redacted<string>,
    adAccountId: string,
    bookmark?: string
  ) {
    if (
      !(
        Redacted.value(token).trim() &&
        Schema.is(PinterestAdAccountId)(adAccountId)
      ) ||
      (bookmark !== undefined && !Schema.is(bookmarkSchema)(bookmark))
    ) {
      return yield* Effect.fail("invalid" as const);
    }
    const url = new URL(`${apiBase}/ad_accounts/${adAccountId}/campaigns`);
    url.searchParams.set("page_size", String(pageSize));
    if (bookmark) {
      url.searchParams.set("bookmark", bookmark);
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
    for (const row of page.items) {
      if (row.ad_account_id !== adAccountId || seen.has(row.id)) {
        return yield* Effect.fail("invalid" as const);
      }
      seen.add(row.id);
      items.push({
        id: row.id,
        adAccountId: row.ad_account_id,
        name: row.name,
        status: row.status,
        objective: row.objective_type ?? null,
        dailySpendCapMicros: row.daily_spend_cap ?? null,
        lifetimeSpendCapMicros: row.lifetime_spend_cap ?? null,
      });
    }
    return { items, bookmark: page.bookmark ?? null };
  }
);

export const listPinterestAdGroups = Effect.fn("PinterestAds.listAdGroups")(
  function* (
    token: Redacted.Redacted<string>,
    adAccountId: string,
    options: {
      readonly campaignId?: string;
      readonly bookmark?: string;
    } = {}
  ) {
    if (
      !(
        Redacted.value(token).trim() &&
        Schema.is(PinterestAdAccountId)(adAccountId)
      ) ||
      (options.campaignId !== undefined &&
        !Schema.is(PinterestAdAccountId)(options.campaignId)) ||
      (options.bookmark !== undefined &&
        !Schema.is(bookmarkSchema)(options.bookmark))
    ) {
      return yield* Effect.fail("invalid" as const);
    }
    const url = new URL(`${apiBase}/ad_accounts/${adAccountId}/ad_groups`);
    url.searchParams.set("page_size", String(pageSize));
    if (options.campaignId) {
      url.searchParams.set("campaign_ids", options.campaignId);
    }
    if (options.bookmark) {
      url.searchParams.set("bookmark", options.bookmark);
    }
    const page = yield* advertisingJson(
      url,
      { method: "GET", headers: headers(token) },
      adGroupPage,
      1_000_000,
      "invalid"
    );
    const seen = new Set<string>();
    const items = [];
    for (const row of page.items) {
      if (
        row.ad_account_id !== adAccountId ||
        (options.campaignId && row.campaign_id !== options.campaignId) ||
        seen.has(row.id)
      ) {
        return yield* Effect.fail("invalid" as const);
      }
      seen.add(row.id);
      items.push({
        id: row.id,
        adAccountId: row.ad_account_id,
        campaignId: row.campaign_id,
        name: row.name,
        status: row.status,
        budgetMicros: row.budget_in_micro_currency ?? null,
        billableEvent: row.billable_event ?? null,
      });
    }
    return { items, bookmark: page.bookmark ?? null };
  }
);

export const listPinterestAds = Effect.fn("PinterestAds.listAds")(function* (
  token: Redacted.Redacted<string>,
  adAccountId: string,
  options: {
    readonly campaignId?: string;
    readonly adGroupId?: string;
    readonly bookmark?: string;
  } = {}
) {
  if (
    !(
      Redacted.value(token).trim() &&
      Schema.is(PinterestAdAccountId)(adAccountId)
    ) ||
    (options.campaignId !== undefined &&
      !Schema.is(PinterestAdAccountId)(options.campaignId)) ||
    (options.adGroupId !== undefined &&
      !Schema.is(PinterestAdAccountId)(options.adGroupId)) ||
    (options.bookmark !== undefined &&
      !Schema.is(bookmarkSchema)(options.bookmark))
  ) {
    return yield* Effect.fail("invalid" as const);
  }
  const url = new URL(`${apiBase}/ad_accounts/${adAccountId}/ads`);
  url.searchParams.set("page_size", String(pageSize));
  if (options.campaignId) {
    url.searchParams.set("campaign_ids", options.campaignId);
  }
  if (options.adGroupId) {
    url.searchParams.set("ad_group_ids", options.adGroupId);
  }
  if (options.bookmark) {
    url.searchParams.set("bookmark", options.bookmark);
  }
  const page = yield* advertisingJson(
    url,
    { method: "GET", headers: headers(token) },
    adPage,
    1_000_000,
    "invalid"
  );
  const seen = new Set<string>();
  const items = [];
  for (const row of page.items) {
    if (
      row.ad_account_id !== adAccountId ||
      (options.campaignId && row.campaign_id !== options.campaignId) ||
      (options.adGroupId && row.ad_group_id !== options.adGroupId) ||
      seen.has(row.id)
    ) {
      return yield* Effect.fail("invalid" as const);
    }
    seen.add(row.id);
    items.push({
      id: row.id,
      adAccountId: row.ad_account_id,
      campaignId: row.campaign_id,
      adGroupId: row.ad_group_id,
      name: row.name ?? null,
      status: row.status,
      creativeType: row.creative_type ?? null,
    });
  }
  return { items, bookmark: page.bookmark ?? null };
});

export const pinterestAdsReport = Effect.fn("PinterestAds.report")(function* (
  token: Redacted.Redacted<string>,
  input: typeof reportInputSchema.Type
) {
  if (
    !Schema.is(reportInputSchema)(input) ||
    input.since > input.until ||
    Date.parse(input.until) - Date.parse(input.since) > 90 * 86_400_000 ||
    !Redacted.value(token).trim() ||
    (input.level === "campaign" && !input.campaignIds?.length)
  ) {
    return yield* Effect.fail("invalid" as const);
  }
  const { adAccountId, currency, level, campaignIds, since, until } = input;
  const path =
    level === "account"
      ? `${apiBase}/ad_accounts/${adAccountId}/analytics`
      : `${apiBase}/ad_accounts/${adAccountId}/campaigns/analytics`;
  const url = new URL(path);
  url.searchParams.set("start_date", since);
  url.searchParams.set("end_date", until);
  url.searchParams.set("granularity", "DAY");
  url.searchParams.set(
    "columns",
    "SPEND_IN_MICRO_DOLLAR,IMPRESSION_1,CLICKTHROUGH_1"
  );
  const allowedCampaigns = campaignIds ? new Set(campaignIds) : null;
  if (level === "campaign" && campaignIds) {
    url.searchParams.set("campaign_ids", campaignIds.join(","));
  }
  const data = yield* advertisingJson(
    url,
    { method: "GET", headers: headers(token) },
    analyticsResponse,
    4_000_000,
    "invalid"
  );
  const seen = new Set<string>();
  const rows = [];
  for (const row of data) {
    if (row.DATE < since || row.DATE > until) {
      return yield* Effect.fail("invalid" as const);
    }
    const entityId = level === "account" ? adAccountId : row.CAMPAIGN_ID;
    if (!entityId || (allowedCampaigns && !allowedCampaigns.has(entityId))) {
      return yield* Effect.fail("invalid" as const);
    }
    const key = `${entityId}/${row.DATE}`;
    if (seen.has(key)) {
      return yield* Effect.fail("invalid" as const);
    }
    seen.add(key);
    rows.push({
      id: entityId,
      date: row.DATE,
      spendMicros: String(Math.round(row.SPEND_IN_MICRO_DOLLAR ?? 0)),
      impressions: String(Math.round(row.IMPRESSION_1 ?? 0)),
      clicks: String(Math.round(row.CLICKTHROUGH_1 ?? 0)),
    });
  }
  return { adAccountId, currency, level, since, until, rows };
});
