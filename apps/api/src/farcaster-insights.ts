import {
  castHash,
  castPermalink,
  FARCASTER_API_BASE,
  signerCredentials,
  verifyFarcasterSigner,
} from "@delulu/connections";
import type { InsightMedia } from "@delulu/core/domain/analytics";
import type { InsightPeriodRequest } from "@delulu/services";
import { Effect, Schema } from "effect";
import {
  deliveryInsights,
  interactionCount,
  totalInteractions,
} from "./delivery-insights";
import { fetchInsightsJson, providerError } from "./insights-http";

const response = Schema.Struct({
  result: Schema.Struct({
    casts: Schema.Array(
      Schema.Struct({
        hash: Schema.String,
        author: Schema.Struct({ fid: Schema.Int }),
        text: Schema.String,
        reactions: Schema.optional(
          Schema.Struct({
            likes_count: interactionCount,
            recasts_count: interactionCount,
          })
        ),
        replies: Schema.optional(Schema.Struct({ count: interactionCount })),
      })
    ),
  }),
});
const reconnect = () =>
  providerError(
    "Reconnect the approved signer for this Farcaster account.",
    false
  );

export const farcasterPeriod = Effect.fn("Farcaster.period")(function* (
  connection: { profileId: string; accessToken: string },
  request: InsightPeriodRequest
) {
  const selected = new Map<string, { id: string; publishedAt: string }>();
  for (const delivery of request.deliveries?.slice(0, 25) ?? []) {
    const hash = delivery.id.toLowerCase();
    if (!castHash.safeParse(hash).success || selected.has(hash)) {
      return yield* providerError("Invalid Farcaster delivery receipt", false);
    }
    selected.set(hash, delivery);
  }
  if (!selected.size) {
    return deliveryInsights(request, []);
  }
  const credentials = yield* Effect.try({
    try: () => signerCredentials.parse(JSON.parse(connection.accessToken)),
    catch: reconnect,
  });
  const fid = yield* Effect.tryPromise({
    try: () => verifyFarcasterSigner(credentials),
    catch: () => providerError("Farcaster signer lookup failed", true),
  });
  if (fid !== connection.profileId) {
    return yield* reconnect();
  }
  const url = new URL(FARCASTER_API_BASE + "/casts/");
  url.searchParams.set("casts", [...selected.keys()].join(","));
  const { result } = yield* fetchInsightsJson(
    response,
    url,
    credentials.apiKey,
    "Farcaster"
  );
  const media: InsightMedia[] = [];
  for (const cast of result.casts) {
    const hash = cast.hash.toLowerCase();
    const delivery = selected.get(hash);
    if (!delivery || String(cast.author.fid) !== fid) {
      return yield* providerError("Unexpected Farcaster cast or author", false);
    }
    selected.delete(hash);
    media.push({
      ...delivery,
      caption: cast.text,
      mediaType: "CAST",
      permalink: castPermalink(delivery.id),
      impressions: null,
      reach: null,
      engagements: totalInteractions(
        cast.reactions?.likes_count,
        cast.reactions?.recasts_count,
        cast.replies?.count
      ),
    });
  }
  return deliveryInsights(request, media);
});
