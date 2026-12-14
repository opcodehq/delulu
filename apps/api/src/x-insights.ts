import { InsightMedia } from "@delulu/core/domain/analytics";
import { Effect, Schema } from "effect";
import { dailyInsights, date, dayMs, type ReportDates } from "./daily-insights";
import { fetchInsightsJson, providerError } from "./insights-http";

const base = "https://api.x.com/2/";
const identifier = /^[1-9]\d{0,18}$/;
const invalid = () =>
  providerError("Invalid X reporting response or destination", false);
const errors = Schema.optional(Schema.Array(Schema.Unknown));
const identity = Schema.Struct({
  data: Schema.Struct({ id: Schema.String }),
  errors,
});
const timeline = Schema.Struct({
  data: Schema.optional(
    Schema.Array(
      Schema.Struct({
        id: Schema.String,
        author_id: Schema.String,
        created_at: Schema.String,
        text: Schema.String,
      })
    )
  ),
  meta: Schema.optional(
    Schema.Struct({
      result_count: Schema.Int,
      next_token: Schema.optional(Schema.String),
    })
  ),
  errors,
});
const count = Schema.optional(
  Schema.NullOr(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)))
);
const analytics = Schema.Struct({
  data: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      timestamped_metrics: Schema.optional(
        Schema.NullOr(
          Schema.Array(
            Schema.Struct({
              timestamp: Schema.String,
              metrics: Schema.Struct({
                impressions: count,
                engagements: count,
              }),
            })
          )
        )
      ),
    })
  ),
  errors,
});
interface Metrics {
  impressions: number | null;
  engagements: number | null;
}
const add = (a: Metrics, b?: Metrics): Metrics => ({
  impressions:
    a.impressions === null || b?.impressions == null
      ? null
      : a.impressions + b.impressions,
  engagements:
    a.engagements === null || b?.engagements == null
      ? null
      : a.engagements + b.engagements,
});
const utc = (day: string) => day + "T00:00:00Z";

const sampleLimit = 100;
const pageLimit = 5;
type TimelinePost = NonNullable<typeof timeline.Type.data>[number];

const timelinePosts = Effect.fn("X.timelinePosts")(function* (
  profileId: string,
  accessToken: string,
  until: string
) {
  const posts = new Map<string, TimelinePost>();
  const cursors = new Set<string>();
  let cursor: string | undefined;
  for (let page = 0; page < pageLimit; page++) {
    const url = new URL(base + "users/" + profileId + "/tweets");
    const size = Math.max(5, sampleLimit - posts.size);
    url.search = new URLSearchParams({
      max_results: String(size),
      exclude: "retweets",
      end_time: utc(until),
      "post.fields": "author_id,created_at,text",
      ...(cursor ? { pagination_token: cursor } : {}),
    }).toString();
    const result = yield* fetchInsightsJson(timeline, url, accessToken, "X");
    const items = result.data ?? [];
    if (
      result.errors?.length ||
      items.length > size ||
      (!result.data && result.meta?.result_count !== 0) ||
      (result.meta && result.meta.result_count !== items.length)
    ) {
      return yield* invalid();
    }
    const pageIds = new Set<string>();
    for (const item of items) {
      const previous = posts.get(item.id);
      if (
        !identifier.test(item.id) ||
        pageIds.has(item.id) ||
        item.author_id !== profileId ||
        !(Date.parse(item.created_at) < Date.parse(until)) ||
        (previous &&
          (previous.text !== item.text ||
            Date.parse(previous.created_at) !== Date.parse(item.created_at)))
      ) {
        return yield* invalid();
      }
      pageIds.add(item.id);
      if (!previous && posts.size < sampleLimit) {
        posts.set(item.id, item);
      }
    }
    cursor = result.meta?.next_token;
    if (posts.size === sampleLimit || cursor === undefined) {
      return [...posts.values()];
    }
    if (!cursor.trim() || cursors.has(cursor)) {
      return yield* invalid();
    }
    cursors.add(cursor);
  }
  return yield* providerError(
    "X timeline could not be completed within the reporting request limit",
    false
  );
});

export const xPeriod = Effect.fn("X.period")(function* (
  account: { profileId: string; accessToken: string },
  range: ReportDates
) {
  const { profileId, accessToken } = account;
  if (!identifier.test(profileId)) {
    return yield* invalid();
  }
  const me = yield* fetchInsightsJson(
    identity,
    new URL(base + "users/me"),
    accessToken,
    "X"
  );
  if (me.errors?.length || me.data.id !== profileId) {
    return yield* invalid();
  }
  const posts = yield* timelinePosts(profileId, accessToken, range.until);
  if (!posts.length) {
    return { period: dailyInsights(range, new Map()), media: [] };
  }
  const ids = new Set(posts.map((post) => post.id));
  const endpoint = new URL(base + "tweets/analytics");
  endpoint.search = new URLSearchParams({
    ids: [...ids].join(","),
    start_time: utc(range.since),
    end_time: utc(range.until),
    granularity: "daily",
    "analytics.fields": "id,timestamped_metrics,impressions,engagements",
  }).toString();
  const response = yield* fetchInsightsJson(
    analytics,
    endpoint,
    accessToken,
    "X"
  );
  if (response.errors?.length) {
    return yield* invalid();
  }
  const byPost = new Map<string, Map<number, Metrics>>();
  for (const row of response.data) {
    if (!ids.has(row.id) || byPost.has(row.id)) {
      return yield* invalid();
    }
    const days = new Map<number, Metrics>();
    for (const bucket of row.timestamped_metrics ?? []) {
      const time = Date.parse(bucket.timestamp);
      if (
        !Number.isFinite(time) ||
        time % dayMs !== 0 ||
        time < Date.parse(range.since) ||
        time >= Date.parse(range.until) ||
        days.has(time)
      ) {
        return yield* invalid();
      }
      days.set(time, {
        impressions: bucket.metrics.impressions ?? null,
        engagements: bucket.metrics.engagements ?? null,
      });
    }
    byPost.set(row.id, days);
  }
  // A missing bucket after publication makes that metric incomplete for the day and the post.
  const records = new Map<string, Metrics & { followersGained: null }>();
  const zero = { impressions: 0, engagements: 0 };
  const media = posts.map((post) => {
    let totals: Metrics = zero;
    const first = Math.floor(Date.parse(post.created_at) / dayMs) * dayMs;
    for (
      let time = Math.max(first, Date.parse(range.since));
      time < Date.parse(range.until);
      time += dayMs
    ) {
      const metrics = byPost.get(post.id)?.get(time);
      const day = date(time);
      records.set(day, {
        ...add(records.get(day) ?? zero, metrics),
        followersGained: null,
      });
      totals = add(totals, metrics);
    }
    return InsightMedia.make({
      id: post.id,
      caption: post.text,
      publishedAt: post.created_at,
      mediaType: "POST",
      permalink: "https://x.com/i/status/" + post.id,
      reach: null,
      ...totals,
    });
  });
  return { period: dailyInsights(range, records), media };
});
