import type { InsightMedia } from "@delulu/core/domain/analytics";
import { blueskyPostUri } from "@delulu/core/publishing/bluesky";
import type { InsightPeriodRequest } from "@delulu/services";
import { Effect, Schema } from "effect";
import {
  interactionCount as count,
  deliveryInsights,
  totalInteractions,
} from "./delivery-insights";
import { fetchInsightsJson, providerError } from "./insights-http";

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
      const engagements = totalInteractions(
        likeCount,
        replyCount,
        repostCount,
        quoteCount
      );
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
  }
  return deliveryInsights(request, media);
});
