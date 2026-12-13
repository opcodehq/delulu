import type { InsightMedia } from "@delulu/core/domain/analytics";
import type { InsightPeriodRequest } from "@delulu/services";
import { Schema } from "effect";
import { dailyInsights, date, dayMs } from "./daily-insights";

export const interactionCount = Schema.optional(
  Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 2_147_483_647 }))
);
export const totalInteractions = (...counts: (number | undefined)[]) => {
  let sum = 0;
  for (const count of counts) {
    if (count === undefined) {
      return null;
    }
    sum += count;
  }
  return sum;
};

// Both public posts and casts return lifetime counters. Days reflect when
// the workspace delivered the post. Missing rows invalidate their whole day.
export function deliveryInsights(
  request: InsightPeriodRequest,
  media: InsightMedia[]
) {
  const deliveries = request.deliveries ?? [];
  const days = new Map<
    string,
    { impressions: null; followersGained: null; engagements: number | null }
  >();
  if (deliveries.length) {
    const cutoff = deliveries[25]?.publishedAt.slice(0, 10);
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
    const totals = new Map(media.map((item) => [item.id, item.engagements]));
    for (const delivery of deliveries.slice(0, 25)) {
      const day = days.get(delivery.publishedAt.slice(0, 10));
      const total = totals.get(delivery.id);
      if (day) {
        day.engagements =
          day.engagements === null || total == null
            ? null
            : day.engagements + total;
      }
    }
  }
  return { period: dailyInsights(request, days), media };
}
