import { AdvertisingDay } from "@delulu/core/domain/advertising";
import { Effect, Redacted, Schema } from "effect";
import { advertisingJson } from "./advertising-http";

const apiBase = "https://api.linkedin.com/rest";
const linkedinVersion = "202607";
const pageSize = 100;

export const LinkedInAdAccountId = Schema.String.check(
  Schema.isPattern(/^[1-9][0-9]{0,19}$/)
);
const currencyCode = Schema.String.check(Schema.isPattern(/^[A-Z]{3}$/));
const decimalString = Schema.String.check(
  Schema.isPattern(/^(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/)
);
const pageTokenSchema = Schema.String.check(
  Schema.isPattern(/^[!-~]{1,4096}$/)
);
const optionalMoney = Schema.optional(
  Schema.NullOr(
    Schema.Struct({
      amount: decimalString,
      currencyCode,
    })
  )
);

const pagingMetadata = Schema.optional(
  Schema.Struct({
    nextPageToken: Schema.optional(pageTokenSchema),
  })
);

const adAccountElement = Schema.Struct({
  id: Schema.Union([Schema.Int, LinkedInAdAccountId]),
  name: Schema.String.check(Schema.isMaxLength(512)),
  currency: currencyCode,
  status: Schema.NonEmptyString,
  type: Schema.optional(Schema.NonEmptyString),
});

const adAccountPage = Schema.Struct({
  elements: Schema.Array(adAccountElement).check(Schema.isMaxLength(pageSize)),
  metadata: pagingMetadata,
});

const campaignElement = Schema.Struct({
  id: Schema.Union([Schema.Int, LinkedInAdAccountId]),
  account: Schema.NonEmptyString,
  name: Schema.String.check(Schema.isMaxLength(512)),
  status: Schema.NonEmptyString,
  type: Schema.optional(Schema.NonEmptyString),
  costType: Schema.optional(Schema.NonEmptyString),
  dailyBudget: optionalMoney,
  totalBudget: optionalMoney,
});

const campaignPage = Schema.Struct({
  elements: Schema.Array(campaignElement).check(Schema.isMaxLength(pageSize)),
  metadata: pagingMetadata,
});

const creativeElement = Schema.Struct({
  id: Schema.NonEmptyString,
  account: Schema.NonEmptyString,
  campaign: Schema.optional(Schema.NonEmptyString),
  intendedStatus: Schema.NonEmptyString,
});

const creativePage = Schema.Struct({
  elements: Schema.Array(creativeElement).check(Schema.isMaxLength(pageSize)),
  metadata: pagingMetadata,
});

const calendarDate = Schema.Struct({
  year: Schema.Int,
  month: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 12 })),
  day: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 31 })),
});

const analyticsElement = Schema.Struct({
  pivotValues: Schema.Array(Schema.NonEmptyString).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(1)
  ),
  dateRange: Schema.Struct({
    start: calendarDate,
    end: Schema.optional(calendarDate),
  }),
  impressions: Schema.optional(
    Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))
  ),
  clicks: Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  costInLocalCurrency: Schema.optional(decimalString),
  costInUsd: Schema.optional(decimalString),
});

const analyticsResponse = Schema.Struct({
  elements: Schema.Array(analyticsElement).check(Schema.isMaxLength(15_000)),
});

const reportInputSchema = Schema.Struct({
  accountId: LinkedInAdAccountId,
  currency: currencyCode,
  level: Schema.Literals(["account", "campaign", "creative"]),
  since: AdvertisingDay,
  until: AdvertisingDay,
});

const pivotByLevel = {
  account: "ACCOUNT",
  campaign: "CAMPAIGN",
  creative: "CREATIVE",
} as const;

const urnPrefixByLevel = {
  account: "urn:li:sponsoredAccount:",
  campaign: "urn:li:sponsoredCampaign:",
  creative: "urn:li:sponsoredCreative:",
} as const;

function headers(token: Redacted.Redacted<string>) {
  return {
    Authorization: `Bearer ${Redacted.value(token)}`,
    "LinkedIn-Version": linkedinVersion,
    "X-Restli-Protocol-Version": "2.0.0",
  };
}

function normalizeId(value: string | number) {
  const text = String(value);
  return Schema.is(LinkedInAdAccountId)(text) ? text : null;
}

function formatDay(date: typeof calendarDate.Type) {
  const year = String(date.year).padStart(4, "0");
  const month = String(date.month).padStart(2, "0");
  const day = String(date.day).padStart(2, "0");
  const formatted = `${year}-${month}-${day}`;
  return Schema.is(AdvertisingDay)(formatted) ? formatted : null;
}

function restliDateRange(since: string, until: string) {
  const [sy, sm, sd] = since.split("-").map(Number);
  const [ey, em, ed] = until.split("-").map(Number);
  return `(start:(year:${sy},month:${sm},day:${sd}),end:(year:${ey},month:${em},day:${ed}))`;
}

export const listLinkedInAdAccounts = Effect.fn("LinkedInAds.listAccounts")(
  function* (token: Redacted.Redacted<string>, pageToken?: string) {
    if (
      !Redacted.value(token).trim() ||
      (pageToken !== undefined && !Schema.is(pageTokenSchema)(pageToken))
    ) {
      return yield* Effect.fail("invalid" as const);
    }
    const url = new URL(`${apiBase}/adAccounts`);
    url.searchParams.set("q", "search");
    url.searchParams.set("pageSize", String(pageSize));
    if (pageToken) {
      url.searchParams.set("pageToken", pageToken);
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
    for (const row of page.elements) {
      const id = normalizeId(row.id);
      if (!id || seen.has(id)) {
        return yield* Effect.fail("invalid" as const);
      }
      seen.add(id);
      items.push({
        id,
        name: row.name,
        currency: row.currency,
        status: row.status,
        type: row.type ?? null,
      });
    }
    return {
      items,
      nextPageToken: page.metadata?.nextPageToken ?? null,
    };
  }
);

export const listLinkedInCampaigns = Effect.fn("LinkedInAds.listCampaigns")(
  function* (
    token: Redacted.Redacted<string>,
    accountId: string,
    pageToken?: string
  ) {
    if (
      !(
        Redacted.value(token).trim() &&
        Schema.is(LinkedInAdAccountId)(accountId)
      ) ||
      (pageToken !== undefined && !Schema.is(pageTokenSchema)(pageToken))
    ) {
      return yield* Effect.fail("invalid" as const);
    }
    const expectedAccountUrn = `urn:li:sponsoredAccount:${accountId}`;
    const url = new URL(`${apiBase}/adAccounts/${accountId}/adCampaigns`);
    url.searchParams.set("q", "search");
    url.searchParams.set("pageSize", String(pageSize));
    if (pageToken) {
      url.searchParams.set("pageToken", pageToken);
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
    for (const row of page.elements) {
      const id = normalizeId(row.id);
      if (!id || row.account !== expectedAccountUrn || seen.has(id)) {
        return yield* Effect.fail("invalid" as const);
      }
      seen.add(id);
      items.push({
        id,
        accountId,
        name: row.name,
        status: row.status,
        type: row.type ?? null,
        costType: row.costType ?? null,
        dailyBudget: row.dailyBudget ?? null,
        totalBudget: row.totalBudget ?? null,
      });
    }
    return {
      items,
      nextPageToken: page.metadata?.nextPageToken ?? null,
    };
  }
);

export const listLinkedInCreatives = Effect.fn("LinkedInAds.listCreatives")(
  function* (
    token: Redacted.Redacted<string>,
    accountId: string,
    pageToken?: string
  ) {
    if (
      !(
        Redacted.value(token).trim() &&
        Schema.is(LinkedInAdAccountId)(accountId)
      ) ||
      (pageToken !== undefined && !Schema.is(pageTokenSchema)(pageToken))
    ) {
      return yield* Effect.fail("invalid" as const);
    }
    const expectedAccountUrn = `urn:li:sponsoredAccount:${accountId}`;
    const url = new URL(`${apiBase}/adAccounts/${accountId}/creatives`);
    url.searchParams.set("q", "criteria");
    url.searchParams.set("pageSize", String(pageSize));
    if (pageToken) {
      url.searchParams.set("pageToken", pageToken);
    }
    const page = yield* advertisingJson(
      url,
      { method: "GET", headers: headers(token) },
      creativePage,
      1_000_000,
      "invalid"
    );
    const seen = new Set<string>();
    const items = [];
    for (const row of page.elements) {
      if (row.account !== expectedAccountUrn || seen.has(row.id)) {
        return yield* Effect.fail("invalid" as const);
      }
      seen.add(row.id);
      items.push({
        id: row.id,
        accountId,
        campaignUrn: row.campaign ?? null,
        status: row.intendedStatus,
      });
    }
    return {
      items,
      nextPageToken: page.metadata?.nextPageToken ?? null,
    };
  }
);

export const linkedinAdsReport = Effect.fn("LinkedInAds.report")(function* (
  token: Redacted.Redacted<string>,
  input: typeof reportInputSchema.Type
) {
  if (
    !Schema.is(reportInputSchema)(input) ||
    input.since > input.until ||
    Date.parse(input.until) - Date.parse(input.since) > 90 * 86_400_000 ||
    !Redacted.value(token).trim()
  ) {
    return yield* Effect.fail("invalid" as const);
  }
  const { accountId, currency, level, since, until } = input;
  const expectedAccountUrn = `urn:li:sponsoredAccount:${accountId}`;
  const encodedAccountUrn = encodeURIComponent(expectedAccountUrn);
  const query = [
    "q=analytics",
    `pivot=${pivotByLevel[level]}`,
    "timeGranularity=DAILY",
    `dateRange=${restliDateRange(since, until)}`,
    `accounts=List(${encodedAccountUrn})`,
    "fields=pivotValues,dateRange,impressions,clicks,costInLocalCurrency,costInUsd",
  ].join("&");
  const url = new URL(`${apiBase}/adAnalytics?${query}`);
  const result = yield* advertisingJson(
    url,
    { method: "GET", headers: headers(token) },
    analyticsResponse,
    4_000_000,
    "invalid"
  );
  const prefix = urnPrefixByLevel[level];
  const seen = new Set<string>();
  const rows = [];
  for (const element of result.elements) {
    const pivotUrn = element.pivotValues[0];
    const date = formatDay(element.dateRange.start);
    if (
      !pivotUrn?.startsWith(prefix) ||
      (level === "account" && pivotUrn !== expectedAccountUrn) ||
      !date ||
      date < since ||
      date > until
    ) {
      return yield* Effect.fail("invalid" as const);
    }
    const entityId = pivotUrn.slice(prefix.length);
    const key = `${entityId}/${date}`;
    if (!entityId || seen.has(key)) {
      return yield* Effect.fail("invalid" as const);
    }
    seen.add(key);
    rows.push({
      id: entityId,
      date,
      impressions: String(element.impressions ?? 0),
      clicks: String(element.clicks ?? 0),
      spendLocal: element.costInLocalCurrency ?? "0",
      spendUsd: element.costInUsd ?? "0",
    });
  }
  return { accountId, currency, level, since, until, rows };
});
