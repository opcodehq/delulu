import {
  accountHistoryStart,
  InsightPeriod,
  type InsightTotals,
} from "@delulu/core/domain/analytics";
import { DateTime, Effect, Schema } from "effect";

export interface ReportDates {
  readonly historyStart?: string | null;
  readonly since: string;
  readonly until: string;
}
export const retainedReportStart = Effect.fnUntraced(function* (
  range: ReportDates
) {
  const earliest =
    range.historyStart ?? accountHistoryStart(yield* DateTime.now);
  return range.since < earliest ? earliest : range.since;
});
export const dayMs = 86_400_000;
export const date = (time: number) => new Date(time).toISOString().slice(0, 10);
export const lastDay = (range: ReportDates) =>
  date(Date.parse(range.until) - dayMs);

type DailyCounts = Pick<
  InsightTotals,
  "impressions" | "engagements" | "followersGained"
>;
export function dailyInsights(
  range: ReportDates,
  records: ReadonlyMap<string, DailyCounts>,
  outsideHistory = false
) {
  const points: InsightPeriod["points"][number][] = [];
  const gap = { impressions: null, engagements: null, followersGained: null };
  for (
    let time = Date.parse(range.since);
    time < Date.parse(range.until);
    time += dayMs
  ) {
    const day = date(time);
    points.push({
      date: day,
      reach: null,
      profileViews: null,
      ...(records.get(day) ?? gap),
    });
  }
  const missing: Record<
    string,
    "outside_history" | "not_reported" | "incomplete_period"
  > = { reach: "not_reported", profileViews: "not_reported" };
  const total = (field: keyof DailyCounts) => {
    let count = 0;
    let sum = 0;
    for (const point of points) {
      const value = point[field];
      if (value !== null) {
        sum += value;
        count++;
      }
    }
    if (count > 0 && count === points.length) {
      return sum;
    }
    missing[field] = outsideHistory
      ? "outside_history"
      : count
        ? "incomplete_period"
        : "not_reported";
    return null;
  };
  return InsightPeriod.make({
    since: range.since,
    until: range.until,
    points,
    totals: {
      reach: null,
      profileViews: null,
      impressions: total("impressions"),
      engagements: total("engagements"),
      followersGained: total("followersGained"),
    },
    missing,
  });
}

export const calendar = Schema.Struct({
  year: Schema.Int,
  month: Schema.Int,
  day: Schema.Int,
});
export function calendarDay(value: typeof calendar.Type) {
  const time = Date.UTC(value.year, value.month - 1, value.day);
  const parsed = new Date(time);
  return parsed.getUTCFullYear() === value.year &&
    parsed.getUTCMonth() + 1 === value.month &&
    parsed.getUTCDate() === value.day
    ? time
    : Number.NaN;
}
