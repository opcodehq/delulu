import { InsightMedia } from "@delulu/core/domain/analytics";
import { Effect, Schema } from "effect";
import { dailyInsights, date, dayMs, type ReportDates } from "./daily-insights";
import { fetchInsightsJson, providerError } from "./insights-http";

const base = "https://open.tiktokapis.com/v2/";
const videoId = /^\d{1,24}$/;
const invalid = () =>
  providerError("Invalid TikTok video report or creator", false);
const status = Schema.Struct({ code: Schema.String });
const identity = Schema.Struct({
  data: Schema.optional(
    Schema.Struct({
      user: Schema.optional(Schema.Struct({ open_id: Schema.String })),
    })
  ),
  error: status,
});
const count = Schema.optional(Schema.Int);
const video = Schema.Struct({
  id: Schema.String,
  create_time: Schema.Int,
  title: Schema.optional(Schema.String),
  video_description: Schema.optional(Schema.String),
  share_url: Schema.optional(Schema.String),
  view_count: count,
  like_count: count,
  comment_count: count,
  share_count: count,
});
const page = Schema.Struct({
  data: Schema.optional(
    Schema.Struct({
      videos: Schema.optional(Schema.Array(video)),
      cursor: Schema.optional(Schema.Int),
      has_more: Schema.optional(Schema.Boolean),
    })
  ),
  error: status,
});
const providerFailure = (code: string) =>
  providerError(
    "TikTok video reporting failed",
    code === "rate_limit_exceeded" || code === "internal_error"
  );
const permalink = (item: typeof video.Type) => {
  if (!(item.share_url && URL.canParse(item.share_url))) {
    return null;
  }
  const url = new URL(item.share_url);
  if (
    url.origin !== "https://www.tiktok.com" ||
    url.username ||
    url.password ||
    !url.pathname.endsWith("/video/" + item.id)
  ) {
    return null;
  }
  return url.origin + url.pathname;
};
const plus = (left: number | null, right: number | null) =>
  left === null || right === null ? null : left + right;

export const tiktokPeriod = Effect.fn("TikTok.period")(function* (
  account: { profileId: string; accessToken: string },
  range: ReportDates
) {
  const me = yield* fetchInsightsJson(
    identity,
    new URL(base + "user/info/?fields=open_id"),
    account.accessToken,
    "TikTok"
  );
  if (me.error.code !== "ok") {
    return yield* providerFailure(me.error.code);
  }
  if (!account.profileId || me.data?.user?.open_id !== account.profileId) {
    return yield* invalid();
  }
  const url = new URL(
    base +
      "video/list/?fields=id,create_time,title,video_description,share_url,view_count,like_count,comment_count,share_count"
  );
  const start = Date.parse(range.since);
  const end = Date.parse(range.until);
  const videos = new Map<string, typeof video.Type>();
  let cursor = end;
  let completeFrom = start;
  for (let index = 0; index < 5; index++) {
    const response = yield* fetchInsightsJson(
      page,
      url,
      account.accessToken,
      "TikTok",
      undefined,
      { cursor, max_count: 20 }
    );
    if (response.error.code !== "ok") {
      return yield* providerFailure(response.error.code);
    }
    const data = response.data;
    if (
      !data?.videos ||
      data.videos.length > 20 ||
      data.has_more === undefined
    ) {
      return yield* invalid();
    }
    let reachedStart = false;
    for (const item of data.videos) {
      const time = item.create_time * 1000;
      if (
        !videoId.test(item.id) ||
        time <= 0 ||
        time >= end ||
        [
          item.like_count,
          item.share_count,
          item.comment_count,
          item.view_count,
        ].some((value) => value !== undefined && value < 0)
      ) {
        return yield* invalid();
      }
      const prior = videos.get(item.id);
      if (prior && prior.create_time !== item.create_time) {
        return yield* invalid();
      }
      if (time < start) {
        reachedStart = true;
        continue;
      }
      // Pages may overlap while lifetime counters are being corrected.
      videos.set(item.id, item);
    }
    if (!data.has_more || reachedStart) {
      break;
    }
    if (
      data.cursor === undefined ||
      data.cursor <= 0 ||
      data.cursor >= cursor
    ) {
      return yield* invalid();
    }
    cursor = data.cursor;
    if (cursor <= start) {
      break;
    }
    // If the page budget is exhausted, never total a partially traversed day.
    if (index === 4) {
      completeFrom = Math.ceil(cursor / dayMs) * dayMs;
    }
  }
  const media: InsightMedia[] = [];
  for (const item of videos.values()) {
    const { like_count, comment_count, share_count } = item;
    media.push(
      InsightMedia.make({
        id: item.id,
        mediaType: "VIDEO",
        caption: item.title || item.video_description || null,
        publishedAt: new Date(item.create_time * 1000).toISOString(),
        permalink: permalink(item),
        impressions: item.view_count ?? null,
        engagements:
          like_count === undefined ||
          comment_count === undefined ||
          share_count === undefined
            ? null
            : like_count + comment_count + share_count,
        reach: null,
      })
    );
  }
  const totals = new Map<
    string,
    {
      impressions: number | null;
      engagements: number | null;
      followersGained: null;
    }
  >();
  for (let time = completeFrom; time < end; time += dayMs) {
    totals.set(date(time), {
      impressions: 0,
      engagements: 0,
      followersGained: null,
    });
  }
  for (const item of media) {
    const day = totals.get(item.publishedAt.slice(0, 10));
    if (day) {
      day.impressions = plus(day.impressions, item.impressions);
      day.engagements = plus(day.engagements, item.engagements);
    }
  }
  return { period: dailyInsights(range, totals), media };
});
