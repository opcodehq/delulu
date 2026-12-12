import { FACEBOOK_GRAPH_VERSION } from "@delulu/connections";
import { InsightMedia } from "@delulu/core/domain/analytics";
import { Effect, Schema } from "effect";
import type { ReportDates } from "./daily-insights";
import { fetchInsightsJson, providerError } from "./insights-http";
import {
  type MetaMetric,
  MetricsResponse,
  pacificMidnight,
  summarizePeriod,
} from "./meta-period";

interface Page {
  profileId: string;
  accessToken: string;
}
const pageMetrics = new Map([
  ["page_media_view", "views"],
  ["page_total_media_view_unique", "reach"],
  ["page_post_engagements", "total_interactions"],
  ["page_daily_follows", "follower_count"],
  ["page_views_total", "profile_views"],
]);
const postMetrics = [
  "post_media_view",
  "post_total_media_view_unique",
  "post_reactions_by_type_total",
];
const invalid = () => providerError("Invalid Facebook Page report", false);
const count = (value: number) => Number.isSafeInteger(value) && value >= 0;
const endpoint = (page: Page, edge: string) =>
  new URL(
    `https://graph.facebook.com/${FACEBOOK_GRAPH_VERSION}/${encodeURIComponent(page.profileId)}/${edge}`
  );

export const facebookPeriod = Effect.fn("Facebook.period")(function* (
  page: Page,
  range: ReportDates
) {
  const url = endpoint(page, "insights");
  url.search = new URLSearchParams({
    metric: [...pageMetrics.keys()].join(","),
    period: "day",
    since: pacificMidnight(range.since),
    until: pacificMidnight(range.until),
  }).toString();
  const response = yield* fetchInsightsJson(
    MetricsResponse,
    url,
    page.accessToken,
    "Facebook"
  );
  const records: MetaMetric[] = [];
  const observed = new Map<string, number>();
  for (const metric of response.data) {
    const name = pageMetrics.get(metric.name);
    if (!name || metric.period !== "day" || !metric.values) {
      return yield* invalid();
    }
    for (const sample of metric.values) {
      const end = Date.parse(sample.end_time ?? "");
      if (!(Number.isFinite(end) && count(sample.value))) {
        return yield* invalid();
      }
      const key = name + new Date(end).toISOString().slice(0, 10);
      if (observed.has(key) && observed.get(key) !== sample.value) {
        return yield* invalid();
      }
      observed.set(key, sample.value);
    }
    records.push({ name, values: metric.values });
  }
  return summarizePeriod(range.since, range.until, [records]);
});

const postInsights = Schema.Struct({
  data: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      period: Schema.Literal("lifetime"),
      values: Schema.Array(
        Schema.Struct({
          value: Schema.Union([
            Schema.Number,
            Schema.Record(Schema.String, Schema.Number),
          ]),
        })
      ),
    })
  ),
});
const published = Schema.Struct({
  data: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      created_time: Schema.String,
      message: Schema.optional(Schema.String),
      permalink_url: Schema.optional(Schema.String),
      insights: Schema.optional(postInsights),
    })
  ),
});
const postId = /^\d+_\d+$/;
const facebookLink = /^https:\/\/(?:www\.)?facebook\.com\//;
export const facebookPosts = Effect.fn("Facebook.posts")(function* (
  page: Page
) {
  const url = endpoint(page, "published_posts");
  url.search = new URLSearchParams({
    limit: "10",
    fields: `id,message,created_time,permalink_url,insights.metric(${postMetrics.join(",")}).period(lifetime)`,
  }).toString();
  const response = yield* fetchInsightsJson(
    published,
    url,
    page.accessToken,
    "Facebook"
  );
  const posts = new Map<string, InsightMedia>();
  for (const item of response.data) {
    const time = Date.parse(item.created_time);
    if (
      !(
        postId.test(item.id) &&
        item.id.startsWith(page.profileId + "_") &&
        Number.isFinite(time)
      )
    ) {
      return yield* invalid();
    }
    const totals = new Map<string, number>();
    for (const metric of item.insights?.data ?? []) {
      if (
        !postMetrics.includes(metric.name) ||
        totals.has(metric.name) ||
        metric.values.length > 1
      ) {
        return yield* invalid();
      }
      const value = metric.values[0]?.value;
      if (value === undefined) {
        continue;
      }
      if (metric.name === "post_reactions_by_type_total") {
        if (typeof value === "number") {
          return yield* invalid();
        }
        const counts = Object.values(value);
        if (!counts.every(count)) {
          return yield* invalid();
        }
        if (counts.length) {
          totals.set(
            metric.name,
            counts.reduce((sum, n) => sum + n, 0)
          );
        }
      } else if (typeof value === "number" && count(value)) {
        totals.set(metric.name, value);
      } else {
        return yield* invalid();
      }
    }
    posts.set(
      item.id,
      InsightMedia.make({
        id: item.id,
        caption: item.message ?? null,
        mediaType: "POST",
        permalink:
          item.permalink_url && facebookLink.test(item.permalink_url)
            ? item.permalink_url
            : null,
        publishedAt: new Date(time).toISOString(),
        impressions: totals.get("post_media_view") ?? null,
        reach: totals.get("post_total_media_view_unique") ?? null,
        engagements: totals.get("post_reactions_by_type_total") ?? null,
      })
    );
  }
  return [...posts.values()].slice(0, 10);
});
