import type { InsightMedia } from "@delulu/core/domain/analytics";
import { blueskyPostUri } from "@delulu/core/publishing/bluesky";
import type { InsightPeriodRequest } from "@delulu/services";
import { Effect, Schema } from "effect";
import { dailyInsights, date, dayMs } from "./daily-insights";
import { fetchInsightsJson, providerError } from "./insights-http";

const count = Schema.optional(
  Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 2_147_483_647 }))
);
const response = Schema.Struct({
  posts: Schema.Array(
    Schema.Struct({
      uri: Schema.String,
      author: Schema.Struct({ did: Schema.String }),
      record: Schema.Struct({
        $type: Schema.Literal("app.bsky.feed.post"),
        text: Schema.String,
      }),
      likeCount: count,
      replyCount: count,
      repostCount: count,
      quoteCount: count,
    })
  ),
});

export const blueskyPeriod = Effect.fn("Bluesky.period")(function* (
  profileId: string,
  request: InsightPeriodRequest
) {
  const deliveries = request.deliveries ?? [];
  const url = new URL(
    "https://public.api.bsky.app/xrpc/app.bsky.feed.getPosts"
  );
  const selected = new Map<string, { publishedAt: string; key: string }>();
  for (const { id, publishedAt } of deliveries.slice(0, 25)) {
    const match = blueskyPostUri.exec(id);
    if (!match || match[1] !== profileId || selected.has(id)) {
      return yield* providerError(
        "Bluesky delivery does not match this account",
        false
      );
    }
    selected.set(id, { publishedAt, key: match[2] });
    url.searchParams.append("uris", id);
  }
  const days = new Map<
    string,
    { impressions: null; followersGained: null; engagements: number | null }
  >();
  // Only days with a known complete set of workspace deliveries can be zero.
  const cutoff = deliveries[25]?.publishedAt.slice(0, 10);
  if (selected.size) {
    for (
      let time = Date.parse(request.since);
      time < Date.parse(request.until);
      time += dayMs
    ) {
      const day = date(time);
      days.set(day, {
        impressions: null,
        followersGained: null,
        engagements: cutoff && day <= cutoff ? null : 0,
      });
    }
  }
  const media: InsightMedia[] = [];
  if (selected.size) {
    const { posts } = yield* fetchInsightsJson(response, url, null, "Bluesky");
    for (const post of posts) {
      const delivery = selected.get(post.uri);
      if (!delivery || post.author.did !== profileId) {
        return yield* providerError("Unexpected Bluesky post or author", false);
      }
      selected.delete(post.uri);
      const { likeCount, replyCount, repostCount, quoteCount } = post;
      const engagements =
        likeCount === undefined ||
        replyCount === undefined ||
        repostCount === undefined ||
        quoteCount === undefined
          ? null
          : likeCount + replyCount + repostCount + quoteCount;
      const day = days.get(delivery.publishedAt.slice(0, 10));
      if (day) {
        day.engagements =
          day.engagements === null || engagements === null
            ? null
            : day.engagements + engagements;
      }
      media.push({
        id: post.uri,
        caption: post.record.text,
        mediaType: "POST",
        publishedAt: delivery.publishedAt,
        permalink: `https://bsky.app/profile/${profileId}/post/${delivery.key}`,
        impressions: null,
        reach: null,
        engagements,
      });
    }
    for (const { publishedAt } of selected.values()) {
      days.delete(publishedAt.slice(0, 10));
    }
  }
  return { period: dailyInsights(request, days), media };
});
