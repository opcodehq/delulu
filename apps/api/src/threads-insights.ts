import { DateTime, Effect } from "effect";
import { fetchInsightsJson, providerError } from "./insights-http";
import {
  type MetaMetric,
  MetricsResponse,
  summarizePeriod,
} from "./meta-period";

export const THREADS_BASE = "https://graph.threads.net/v1.0";
const actions = ["likes", "replies", "reposts", "quotes"];
export const THREADS_METRICS = ["views", ...actions].join(",");
const invalid = () => providerError("Invalid Threads insights response", false);
const count = (value: number) => Number.isSafeInteger(value) && value >= 0;

const midnight = (day: string) =>
  String(
    DateTime.toEpochMillis(
      DateTime.makeZonedUnsafe(day + "T00:00:00Z", {
        timeZone: "America/Los_Angeles",
        adjustForTimeZone: true,
      })
    ) / 1000
  );

function interactions(values: Map<string, number>) {
  return actions.every((name) => values.has(name))
    ? actions.reduce((sum, name) => sum + values.get(name)!, 0)
    : null;
}

export const threadsMediaTotals = Effect.fn("Threads.mediaTotals")(function* (
  metrics: readonly MetaMetric[]
) {
  const values = new Map<string, number>();
  for (const row of metrics) {
    const value = row.values?.[0]?.value;
    if (
      row.period !== "lifetime" ||
      row.values?.length !== 1 ||
      value === undefined ||
      !count(value) ||
      values.has(row.name)
    ) {
      return yield* invalid();
    }
    values.set(row.name, value);
  }
  return {
    impressions: values.get("views") ?? null,
    reach: null,
    engagements: interactions(values),
  };
});

export const threadsPeriod = Effect.fn("Threads.period")(function* (
  connection: { profileId: string; accessToken: string },
  range: { since: string; until: string }
) {
  const url = new URL(
    THREADS_BASE +
      "/" +
      encodeURIComponent(connection.profileId) +
      "/threads_insights"
  );
  url.search = new URLSearchParams({
    metric: THREADS_METRICS,
    since: midnight(range.since),
    until: midnight(range.until),
  }).toString();
  const { data } = yield* fetchInsightsJson(
    MetricsResponse,
    url,
    connection.accessToken,
    "Threads"
  );
  const values = new Map<string, number>();
  const days = new Map<string, number>();
  for (const row of data) {
    if (row.period !== "day") {
      return yield* invalid();
    }
    if (row.name === "views") {
      for (const entry of row.values ?? []) {
        const end = Date.parse(entry.end_time ?? "");
        if (!(Number.isFinite(end) && count(entry.value))) {
          return yield* invalid();
        }
        const day = new Date(end).toISOString().slice(0, 10);
        if (days.has(day) && days.get(day) !== entry.value) {
          return yield* invalid();
        }
        days.set(day, entry.value);
      }
    } else {
      const value = row.total_value?.value;
      if (value === undefined || !count(value) || values.has(row.name)) {
        return yield* invalid();
      }
      values.set(row.name, value);
    }
  }
  // Account views describe the profile. Only media-level views measure post displays.
  const records: MetaMetric[] = [
    {
      name: "profile_views",
      values: [...days].map(([end_time, value]) => ({ end_time, value })),
    },
  ];
  const total = interactions(values);
  if (total !== null) {
    records.push({ name: "total_interactions", total_value: { value: total } });
  }
  return summarizePeriod(range.since, range.until, [records]);
});
