import {
  AdvertisingCount,
  AdvertisingDay,
} from "@delulu/core/domain/advertising";
import { Effect, Redacted, Schema } from "effect";
import { advertisingJson } from "./advertising-http";

const ids = {
  account: "advertiser_id",
  campaign: "campaign_id",
  adGroup: "adgroup_id",
  ad: "ad_id",
} as const;
const id = Schema.String.check(Schema.isPattern(/^[1-9][0-9]{0,19}$/));
const currency = Schema.String.check(Schema.isPattern(/^[A-Z]{3}$/));
const zone = Schema.NonEmptyString.check(Schema.isMaxLength(128));
const request = Schema.Struct({
  advertiserId: id,
  currency,
  timeZone: zone,
  level: Schema.Literals(["account", "campaign", "adGroup", "ad"]),
  since: AdvertisingDay,
  until: AdvertisingDay,
});
const pageSize = 1000;
const dayMetrics = Schema.Struct({
  advertiser_id: id,
  currency,
  timezone: zone,
  spend: Schema.String.check(
    Schema.isPattern(/^(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/)
  ),
  clicks: AdvertisingCount,
  impressions: AdvertisingCount,
});
const pageData = Schema.Struct({
  list: Schema.Array(
    Schema.Struct({
      dimensions: Schema.Record(Schema.String, Schema.String),
      metrics: dayMetrics,
    })
  ).check(Schema.isMaxLength(pageSize)),
  page_info: Schema.Struct({
    page: Schema.Int,
    page_size: Schema.Literal(pageSize),
    total_number: Schema.Int,
    total_page: Schema.Int,
  }),
  extra_info: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
});
const response = Schema.Struct({ code: Schema.Int, data: Schema.Unknown });
interface DailyRow {
  readonly id: string;
  readonly date: string;
  readonly spend: string;
  readonly clicks: string;
  readonly impressions: string;
}

// This endpoint uses POST for read-only reporting. Keep the request tied to
// one advertiser and its own calendar. Never send a publishing credential.
export const tiktokAdsReport = Effect.fn("TikTokAds.report")(function* (
  token: Redacted.Redacted<string>,
  input: typeof request.Type
) {
  if (
    !Schema.is(request)(input) ||
    input.since > input.until ||
    Date.parse(input.until) - Date.parse(input.since) > 30 * 86_400_000 ||
    !Redacted.value(token).trim()
  ) {
    return yield* Effect.fail("invalid" as const);
  }
  const { advertiserId, level, since, until, currency, timeZone } = input;
  const dimension = ids[level];
  const rows: DailyRow[] = [];
  const seen = new Set<string>();
  let total: number | undefined;
  for (let page = 1; ; page++) {
    const result = yield* advertisingJson(
      new URL(
        "https://business-api.tiktok.com/open_api/v2.0/report/integrated/get/"
      ),
      {
        method: "POST",
        headers: {
          "Access-Token": Redacted.value(token),
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          advertiser_ids: [advertiserId],
          dimensions: [dimension, "stat_time_day"],
          metrics: Object.keys(dayMetrics.fields),
          start_date: since,
          end_date: until,
          page,
          page_size: pageSize,
        }),
      },
      response,
      2_000_000,
      "invalid"
    );
    if (result.code !== 0) {
      return yield* Effect.fail("unavailable" as const);
    }
    const {
      list,
      page_info: info,
      extra_info: warnings,
    } = yield* Schema.decodeUnknownEffect(pageData)(result.data).pipe(
      Effect.mapError(() => "invalid" as const)
    );
    // A throttled or capped sample must not appear to be a complete report.
    if (
      (warnings && Object.values(warnings).some(Boolean)) ||
      info.total_number >= 20_000
    ) {
      return yield* Effect.fail("incomplete" as const);
    }
    total ??= info.total_number;
    if (
      info.page !== page ||
      total !== info.total_number ||
      total < 0 ||
      (info.total_page !== Math.ceil(total / pageSize) &&
        !(total === 0 && info.total_page === 1)) ||
      list.length !== Math.min(pageSize, total - rows.length)
    ) {
      return yield* Effect.fail("invalid" as const);
    }
    for (const { dimensions, metrics } of list) {
      const entity = dimensions[dimension];
      const date = dimensions.stat_time_day;
      const key = entity + "/" + date;
      if (
        Object.keys(dimensions).length !== 2 ||
        !Schema.is(id)(entity) ||
        !Schema.is(AdvertisingDay)(date) ||
        date < since ||
        date > until ||
        (level === "account" && entity !== advertiserId) ||
        metrics.advertiser_id !== advertiserId ||
        metrics.currency !== currency ||
        metrics.timezone !== timeZone ||
        seen.has(key)
      ) {
        return yield* Effect.fail("invalid" as const);
      }
      seen.add(key);
      rows.push({
        id: entity,
        date,
        spend: metrics.spend,
        impressions: metrics.impressions,
        clicks: metrics.clicks,
      });
    }
    if (rows.length === total) {
      return { advertiserId, currency, timeZone, level, since, until, rows };
    }
  }
});
