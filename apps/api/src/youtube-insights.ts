import { InsightMedia, InsightPeriod } from "@delulu/core/domain/analytics";
import { Effect, Schema } from "effect";
import { fetchInsightsJson, providerError } from "./insights-http";

interface Channel {
  readonly profileId: string;
  readonly accessToken: string;
}
interface Range {
  readonly since: string;
  readonly until: string;
}
const dayMs = 86_400_000;
const date = (timestamp: number) =>
  new Date(timestamp).toISOString().slice(0, 10);
const reportSchema = Schema.Struct({
  columnHeaders: Schema.Array(Schema.Struct({ name: Schema.String })),
  rows: Schema.optional(Schema.Array(Schema.Array(Schema.Unknown))),
});
const videoSchema = Schema.Struct({
  items: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      snippet: Schema.Struct({
        channelId: Schema.String,
        title: Schema.String,
        publishedAt: Schema.String,
      }),
    })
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
    endDate: date(Date.parse(range.until) - dayMs),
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

const unavailable = { reach: null, profileViews: null };
export const youtubePeriod = Effect.fn("YouTube.period")(function* (
  channel: Channel,
  range: Range
) {
  const records = yield* query(channel, range, "day", 90);
  const points = [];
  const sums = { impressions: 0, engagements: 0, followersGained: 0 };
  const gap = { impressions: null, engagements: null, followersGained: null };
  for (
    let time = Date.parse(range.since);
    time < Date.parse(range.until);
    time += dayMs
  ) {
    const day = date(time);
    const metrics = records.get(day);
    points.push({ date: day, ...unavailable, ...(metrics ?? gap) });
    if (metrics) {
      sums.impressions += metrics.impressions;
      sums.engagements += metrics.engagements;
      sums.followersGained += metrics.followersGained ?? 0;
    }
  }
  const complete = records.size === points.length;
  const reason = records.size ? "incomplete_period" : "not_reported";
  return InsightPeriod.make({
    since: range.since,
    until: range.until,
    points,
    totals: { ...unavailable, ...(complete ? sums : gap) },
    missing: {
      reach: "not_reported",
      profileViews: "not_reported",
      ...(complete
        ? {}
        : {
            impressions: reason,
            engagements: reason,
            followersGained: reason,
          }),
    },
  });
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
  const results = new Map<string, typeof InsightMedia.Type>();
  for (const { id, snippet } of videos.items) {
    const metrics = records.get(id);
    if (!metrics || snippet.channelId !== channel.profileId) {
      continue;
    }
    const time = Date.parse(snippet.publishedAt);
    if (!Number.isFinite(time)) {
      return yield* invalid();
    }
    results.set(
      id,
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
  return [...results.values()];
});
