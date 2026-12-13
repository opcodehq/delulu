import { Effect, Schema } from "effect";
import {
  calendar,
  calendarDay,
  dailyInsights,
  date,
  lastDay,
  type ReportDates,
} from "./daily-insights";
import { fetchInsightsJson, providerError } from "./insights-http";

const impressions = [
  "BUSINESS_IMPRESSIONS_DESKTOP_MAPS",
  "BUSINESS_IMPRESSIONS_MOBILE_MAPS",
  "BUSINESS_IMPRESSIONS_DESKTOP_SEARCH",
  "BUSINESS_IMPRESSIONS_MOBILE_SEARCH",
];
const actions = [
  "WEBSITE_CLICKS",
  "CALL_CLICKS",
  "BUSINESS_DIRECTION_REQUESTS",
];
const requested = [...impressions, ...actions];
const locationId = /^locations\/\d+$/;
const integer = /^\d+$/;
const invalid = () =>
  providerError(
    "Invalid Google Business Profile performance data or location",
    false
  );
const series = Schema.Struct({
  dailyMetric: Schema.String,
  timeSeries: Schema.Struct({
    datedValues: Schema.optional(
      Schema.Array(
        Schema.Struct({ date: calendar, value: Schema.optional(Schema.String) })
      )
    ),
  }),
});
const response = Schema.Struct({
  multiDailyMetricTimeSeries: Schema.Array(
    Schema.Struct({ dailyMetricTimeSeries: Schema.Array(series) })
  ),
});
function completeSum(
  values: ReadonlyMap<string, number>,
  metrics: readonly string[]
) {
  let total = 0;
  for (const metric of metrics) {
    const value = values.get(metric);
    if (value === undefined) {
      return null;
    }
    total += value;
  }
  return Number.isSafeInteger(total) ? total : null;
}

export const googleBusinessPeriod = Effect.fn("GoogleBusiness.period")(
  function* (
    account: { profileId: string; accessToken: string },
    range: ReportDates
  ) {
    if (!locationId.test(account.profileId)) {
      return yield* invalid();
    }
    const url = new URL(
      "https://businessprofileperformance.googleapis.com/v1/" +
        account.profileId +
        ":fetchMultiDailyMetricsTimeSeries"
    );
    for (const metric of requested) {
      url.searchParams.append("dailyMetrics", metric);
    }
    // Google uses inclusive calendar dates at both ends.
    for (const [field, day] of [
      ["start_date", range.since],
      ["end_date", lastDay(range)],
    ] as const) {
      const parts = day.split("-");
      for (const [index, part] of ["year", "month", "day"].entries()) {
        url.searchParams.set(
          "dailyRange." + field + "." + part,
          String(Number(parts[index]))
        );
      }
    }
    const data = yield* fetchInsightsJson(
      response,
      url,
      account.accessToken,
      "GoogleBusiness"
    );
    const days = new Map<string, Map<string, number>>();
    for (const group of data.multiDailyMetricTimeSeries) {
      for (const { dailyMetric, timeSeries } of group.dailyMetricTimeSeries) {
        if (!requested.includes(dailyMetric)) {
          return yield* invalid();
        }
        for (const point of timeSeries.datedValues ?? []) {
          const time = calendarDay(point.date);
          if (!Number.isFinite(time)) {
            return yield* invalid();
          }
          const key = date(time);
          const values = days.get(key) ?? new Map<string, number>();
          // An existing DatedValue omits zero. An absent DatedValue is unreported.
          const raw = point.value ?? "0";
          if (
            key < range.since ||
            key >= range.until ||
            values.has(dailyMetric) ||
            !integer.test(raw) ||
            !Number.isSafeInteger(Number(raw))
          ) {
            return yield* invalid();
          }
          values.set(dailyMetric, Number(raw));
          days.set(key, values);
        }
      }
    }
    return dailyInsights(
      range,
      new Map(
        [...days].map(([key, values]) => [
          key,
          {
            impressions: completeSum(values, impressions),
            engagements: completeSum(values, actions),
            followersGained: null,
          },
        ])
      )
    );
  }
);
