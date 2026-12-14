import { InsightMedia } from "@delulu/core/domain/analytics";
import { Effect, Schema } from "effect";
import {
  dailyInsights,
  date,
  lastDay,
  type ReportDates as Range,
} from "./daily-insights";
import { fetchInsightsJson, providerError } from "./insights-http";

interface Channel {
  readonly profileId: string;
  readonly accessToken: string;
}
const reportSchema = Schema.Struct({
  columnHeaders: Schema.Array(Schema.Struct({ name: Schema.String })),
  rows: Schema.optional(Schema.Array(Schema.Array(Schema.Unknown))),
});
const videoSnippet = Schema.Struct({
  channelId: Schema.String,
  title: Schema.String,
  publishedAt: Schema.String,
});
const sameSnippet = Schema.toEquivalence(videoSnippet);
const videoSchema = Schema.Struct({
  items: Schema.Array(
    Schema.Struct({ id: Schema.String, snippet: videoSnippet })
  ),
});
const videoId = /^[A-Za-z0-9_-]+$/;
const invalid = () => providerError("Invalid YouTube analytics report", false);
const count = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

const query = Effect.fn("YouTube.report")(function* (
  channel: Channel,
  range: Range,
  dimension: "day" | "video",
  limit: number
) {
  const metrics = ["views", "likes", "comments", "shares"];
  if (dimension === "day") {
    metrics.push("subscribersGained");
  }
  const url = new URL("https://youtubeanalytics.googleapis.com/v2/reports");
  url.search = new URLSearchParams({
    ids: "channel==" + channel.profileId,
    dimensions: dimension,
    metrics: metrics.join(","),
    startDate: range.since,
    endDate: lastDay(range),
    sort: dimension === "day" ? "day" : "-views",
    maxResults: String(limit),
  }).toString();
  const report = yield* fetchInsightsJson(
    reportSchema,
    url,
    channel.accessToken,
    "YouTube"
  );
  const names = report.columnHeaders.map(({ name }) => name);
  if (
    names.length !== metrics.length + 1 ||
    ![dimension, ...metrics].every((name) => names.includes(name))
  ) {
    return yield* invalid();
  }
  const records = new Map<
    string,
    { impressions: number; engagements: number; followersGained: number | null }
  >();
  for (const row of report.rows ?? []) {
    const field = (name: string) => row[names.indexOf(name)];
    const key = field(dimension);
    const views = field("views");
    const likes = field("likes");
    const comments = field("comments");
    const shares = field("shares");
    const subscribers = field("subscribersGained");
    if (
      row.length !== names.length ||
      typeof key !== "string" ||
      !count(views) ||
      !count(likes) ||
      !count(comments) ||
      !count(shares)
    ) {
      return yield* invalid();
    }
    if (dimension === "day") {
      if (
        !(
          count(subscribers) &&
          key >= range.since &&
          key < range.until &&
          Number.isFinite(Date.parse(key))
        ) ||
        date(Date.parse(key)) !== key
      ) {
        return yield* invalid();
      }
    } else if (!videoId.test(key)) {
      return yield* invalid();
    }
    const engagements = likes + comments + shares;
    if (!count(engagements)) {
      return yield* invalid();
    }
    const followersGained = count(subscribers) ? subscribers : null;
    const prior = records.get(key);
    if (
      prior &&
      (prior.impressions !== views ||
        prior.engagements !== engagements ||
        prior.followersGained !== followersGained)
    ) {
      return yield* invalid();
    }
    records.set(key, { impressions: views, engagements, followersGained });
    if (records.size > limit) {
      return yield* invalid();
    }
  }
  return records;
});

export const youtubePeriod = Effect.fn("YouTube.period")(function* (
  channel: Channel,
  range: Range
) {
  const records = yield* query(channel, range, "day", 90);
  return dailyInsights(range, records);
});

export const youtubeVideos = Effect.fn("YouTube.videos")(function* (
  channel: Channel,
  request: Range & { limit: number }
) {
  // The dashboard needs at most 50 candidates. One filtered videos.list call covers the whole report.
  const records = yield* query(
    channel,
    request,
    "video",
    Math.min(request.limit, 50)
  );
  if (!records.size) {
    return [];
  }
  const url = new URL("https://www.googleapis.com/youtube/v3/videos");
  url.search = new URLSearchParams({
    part: "snippet",
    id: [...records.keys()].join(","),
    fields: "items(id,snippet(channelId,title,publishedAt))",
  }).toString();
  const videos = yield* fetchInsightsJson(
    videoSchema,
    url,
    channel.accessToken,
    "YouTube"
  );
  const snippets = new Map<string, typeof videoSnippet.Type>();
  for (const { id, snippet } of videos.items) {
    if (!records.has(id)) {
      continue;
    }
    const previous = snippets.get(id);
    if (previous && !sameSnippet(previous, snippet)) {
      return yield* invalid();
    }
    snippets.set(id, snippet);
  }
  // Analytics report order breaks engagement ties. Metadata may arrive in any order.
  const results: (typeof InsightMedia.Type)[] = [];
  for (const [id, metrics] of records) {
    const snippet = snippets.get(id);
    if (snippet?.channelId !== channel.profileId) {
      continue;
    }
    const time = Date.parse(snippet.publishedAt);
    if (!Number.isFinite(time)) {
      return yield* invalid();
    }
    results.push(
      InsightMedia.make({
        id,
        caption: snippet.title,
        mediaType: "VIDEO",
        permalink: "https://www.youtube.com/watch?v=" + id,
        publishedAt: new Date(time).toISOString(),
        impressions: metrics.impressions,
        engagements: metrics.engagements,
        reach: null,
      })
    );
  }
  return results;
});
