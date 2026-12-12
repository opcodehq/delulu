import { InsightMedia } from "@delulu/core/domain/analytics";
import { DateTime, Effect, Schema } from "effect";
import {
  dailyInsights,
  date,
  dayMs,
  lastDay,
  type ReportDates,
} from "./daily-insights";
import { fetchInsightsJson, providerError } from "./insights-http";

const base = "https://api.pinterest.com/v5/";
interface Account {
  profileId: string;
  accessToken: string;
}
const invalid = () =>
  providerError("Invalid Pinterest analytics response", false);
const metrics = Schema.Record(Schema.String, Schema.Number);
const daily = Schema.Struct({
  date: Schema.String,
  data_status: Schema.String,
  metrics: Schema.optional(metrics),
});
const report = Schema.Record(
  Schema.String,
  Schema.Struct({ daily_metrics: Schema.Array(daily) })
);
const pinRow = Schema.Struct({
  pin_id: Schema.String,
  metrics,
  data_status: Schema.Record(Schema.String, Schema.String),
});
const top = Schema.Struct({
  pins: Schema.Array(pinRow),
  sort_by: Schema.Literal("ENGAGEMENT"),
});
const pin = Schema.Struct({
  id: Schema.String,
  is_owner: Schema.Boolean,
  title: Schema.optional(Schema.NullOr(Schema.String)),
  description: Schema.optional(Schema.NullOr(Schema.String)),
  created_at: Schema.String,
});
const pinId = /^\d+$/;
const readable = (value: number | undefined, status: string | undefined) =>
  status === "READY" &&
  value !== undefined &&
  Number.isSafeInteger(value) &&
  value >= 0
    ? value
    : null;
const endpoint = (range: ReportDates, pins = false) => {
  const url = new URL(
    base + "user_account/analytics" + (pins ? "/top_pins" : "")
  );
  url.search = new URLSearchParams({
    start_date: range.since,
    end_date: lastDay(range),
    content_type: "ORGANIC",
    source: "YOUR_PINS",
    metric_types: "IMPRESSION,ENGAGEMENT",
    ...(pins
      ? { sort_by: "ENGAGEMENT", num_of_pins: "10" }
      : { split_field: "NO_SPLIT" }),
  }).toString();
  return url;
};

const verifyAccount = Effect.fn("Pinterest.verifyAccount")(function* (
  account: Account
) {
  const user = yield* fetchInsightsJson(
    Schema.Struct({ username: Schema.String }),
    new URL(base + "user_account"),
    account.accessToken,
    "Pinterest"
  );
  if (user.username !== account.profileId) {
    return yield* providerError(
      "Reconnect Pinterest to confirm the account",
      false
    );
  }
});

export const pinterestPeriod = Effect.fn("Pinterest.period")(function* (
  account: Account,
  range: ReportDates
) {
  const now = yield* DateTime.now;
  const earliest = date(DateTime.toEpochMillis(now) - 90 * dayMs);
  if (range.since < earliest) {
    return dailyInsights(range, new Map(), true);
  }
  yield* verifyAccount(account);
  const response = yield* fetchInsightsJson(
    report,
    endpoint(range),
    account.accessToken,
    "Pinterest"
  );
  // NO_SPLIT produces one aggregate bucket. Never combine multiple audience segments.
  const buckets = Object.values(response);
  if (buckets.length > 1) {
    return yield* invalid();
  }
  const rows = new Map<
    string,
    {
      impressions: number | null;
      engagements: number | null;
      followersGained: null;
    }
  >();
  for (const row of buckets[0]?.daily_metrics ?? []) {
    if (
      row.date < range.since ||
      row.date >= range.until ||
      !Number.isFinite(Date.parse(row.date)) ||
      date(Date.parse(row.date)) !== row.date
    ) {
      return yield* invalid();
    }
    const impressions = readable(row.metrics?.IMPRESSION, row.data_status);
    const engagements = readable(row.metrics?.ENGAGEMENT, row.data_status);
    const prior = rows.get(row.date);
    if (
      prior &&
      (prior.impressions !== impressions || prior.engagements !== engagements)
    ) {
      return yield* invalid();
    }
    rows.set(row.date, { impressions, engagements, followersGained: null });
  }
  return dailyInsights(range, rows);
});

export const pinterestPins = Effect.fn("Pinterest.topPins")(function* (
  account: Account,
  range: ReportDates
) {
  yield* verifyAccount(account);
  const response = yield* fetchInsightsJson(
    top,
    endpoint(range, true),
    account.accessToken,
    "Pinterest"
  );
  const pins = new Map<string, typeof pinRow.Type>();
  for (const item of response.pins) {
    if (!pinId.test(item.pin_id) || pins.has(item.pin_id) || pins.size >= 10) {
      return yield* invalid();
    }
    pins.set(item.pin_id, item);
  }
  const results = yield* Effect.forEach(
    [...pins.values()],
    (item) =>
      Effect.gen(function* () {
        const info = yield* fetchInsightsJson(
          Schema.NullOr(pin),
          new URL(base + "pins/" + item.pin_id),
          account.accessToken,
          "Pinterest",
          () => null
        );
        if (!info?.is_owner) {
          return null;
        }
        const created = Date.parse(info.created_at);
        if (info.id !== item.pin_id || !Number.isFinite(created)) {
          return yield* invalid();
        }
        return InsightMedia.make({
          id: info.id,
          caption: info.title ?? info.description ?? null,
          mediaType: "PIN",
          permalink: "https://www.pinterest.com/pin/" + info.id + "/",
          publishedAt: new Date(created).toISOString(),
          reach: null,
          impressions: readable(
            item.metrics.IMPRESSION,
            item.data_status.IMPRESSION
          ),
          engagements: readable(
            item.metrics.ENGAGEMENT,
            item.data_status.ENGAGEMENT
          ),
        });
      }),
    { concurrency: 3 }
  );
  return results.filter((item) => item !== null);
});
