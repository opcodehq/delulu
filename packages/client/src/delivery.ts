import type { ApiClient } from "./client.js";
import { type DeliverySelection, readDelivery } from "./delivery-selection.js";
import type { EffectRunner } from "./effect.js";

export function getDelivery(
  client: ApiClient,
  run: EffectRunner["run"],
  selection: DeliverySelection,
  includeMetrics = false
) {
  return readDelivery(
    selection,
    (params) => run(client.posts.get({ params })),
    includeMetrics
      ? (params, windowDays) =>
          run(client.analytics.insights({ params, query: { windowDays } }))
      : undefined
  );
}
