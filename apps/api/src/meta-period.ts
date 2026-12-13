import {
  InsightPeriod,
  type InsightTotals,
} from "@delulu/core/domain/analytics";
import { DateTime, Schema } from "effect";

export const pacificMidnight = (day: string) =>
  String(
    DateTime.toEpochMillis(
      DateTime.makeZonedUnsafe(day + "T00:00:00Z", {
        timeZone: "America/Los_Angeles",
        adjustForTimeZone: true,
      })
    ) / 1000
  );

const count = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(0),
  Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER)
);
const metric = Schema.Struct({
  name: Schema.String,
  period: Schema.optional(Schema.String),
  values: Schema.optional(
    Schema.Array(
      Schema.Struct({
        value: count,
        end_time: Schema.optional(Schema.String),
      })
    )
  ),
  total_value: Schema.optional(Schema.Struct({ value: count })),
});
export const MetricsResponse = Schema.Struct({ data: Schema.Array(metric) });
export type MetaMetric = typeof metric.Type;
const fields = {
  views: "impressions",
  total_interactions: "engagements",
  reach: "reach",
  follower_count: "followersGained",
  profile_views: "profileViews",
} as const;
const blank = () => ({
  impressions: null,
  engagements: null,
  reach: null,
  followersGained: null,
  profileViews: null,
});
const dayMs = 86_400_000;
const iso = (time: number) => new Date(time).toISOString().slice(0, 10);

export function reportingWindows(since: string, until: string) {
  const windows = [];
  const stop = Date.parse(until);
  for (let start = Date.parse(since); start < stop; start += 30 * dayMs) {
    windows.push({
      since: iso(start),
      until: iso(Math.min(stop, start + 30 * dayMs)),
    });
  }
  return windows;
}

export function summarizePeriod(
  since: string,
  until: string,
  windows: readonly (readonly MetaMetric[])[],
  availableSince = since
) {
  type Values = { -readonly [K in keyof InsightTotals]: number | null };
  const days = new Map<string, Values>();
  for (let time = Date.parse(since); time < Date.parse(until); time += dayMs) {
    days.set(iso(time), blank());
  }
  const totals: Values = blank();
  const missing: Record<
    string,
    | "outside_history"
    | "not_reported"
    | "incomplete_period"
    | "unique_reach_unavailable"
  > = {};
  for (const [name, field] of Object.entries(fields)) {
    const parts: number[] = [];
    for (const records of windows) {
      let reported: number | undefined;
      for (const record of records) {
        if (record.name !== name) {
          continue;
        }
        if (record.total_value) {
          reported = record.total_value.value;
        }
        for (const point of record.values ?? []) {
          if (!point.end_time) {
            continue;
          }
          const end = Date.parse(point.end_time);
          if (!Number.isFinite(end)) {
            continue;
          }
          const date = iso(end - dayMs);
          const day = date >= availableSince ? days.get(date) : undefined;
          if (day) {
            day[field] = point.value;
          }
        }
      }
      if (reported !== undefined) {
        parts.push(reported);
      }
    }
    const observations = Array.from(days.values())
      .map((d) => d[field])
      .filter((v) => v !== null);
    if (!windows.length || availableSince > since) {
      missing[field] = "outside_history";
    } else if (
      field === "reach" &&
      (windows.length > 1 || (!parts.length && observations.length > 1))
    ) {
      missing[field] = "unique_reach_unavailable";
    } else if (parts.length && parts.length === windows.length) {
      totals[field] = parts.reduce((sum, v) => sum + v, 0);
    } else if (
      observations.length &&
      observations.length === days.size &&
      (field !== "reach" || days.size === 1)
    ) {
      totals[field] = observations.reduce((sum, v) => sum + v, 0);
    } else {
      missing[field] =
        parts.length || observations.length
          ? "incomplete_period"
          : "not_reported";
    }
  }
  return InsightPeriod.make({
    since,
    until,
    totals,
    missing,
    points: Array.from(days, ([date, values]) => ({ date, ...values })),
  });
}

export function mediaTotals(metrics: readonly MetaMetric[]) {
  const values = new Map<string, number>();
  for (const metric of metrics) {
    const value = metric.total_value?.value ?? metric.values?.at(-1)?.value;
    if (value !== undefined) {
      values.set(metric.name, value);
    }
  }
  const actions = ["likes", "comments", "saved", "shares"];
  return {
    impressions: values.get("views") ?? null,
    reach: values.get("reach") ?? null,
    engagements:
      values.get("total_interactions") ??
      (actions.every((name) => values.has(name))
        ? actions.reduce((sum, name) => sum + values.get(name)!, 0)
        : null),
  };
}
