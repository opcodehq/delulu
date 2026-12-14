import type { AnalyticsProviderError } from "@delulu/core/domain/analytics";
import { Effect, Schema } from "effect";
import { fetchInsightsJson, providerError } from "./insights-http";

export const mediaPaging = Schema.optional(
  Schema.Struct({
    next: Schema.optional(Schema.String),
    cursors: Schema.optional(
      Schema.Struct({ after: Schema.optional(Schema.String) })
    ),
  })
);

const maxMediaPages = 10;

// A short or empty Graph page may have a successor. Use only the opaque
// cursor on the original endpoint. The provider's next URL can contain secrets.
export const collectMetaMedia = Effect.fnUntraced(function* <
  A extends { readonly paging?: typeof mediaPaging.Type },
  I,
>(
  endpoint: URL,
  provider: "Instagram" | "Threads" | "Facebook",
  token: string,
  limit: number,
  schema: Schema.Codec<A, I>,
  collect: (response: A) => Effect.Effect<number, AnalyticsProviderError>
) {
  const cursors = new Set<string>();
  let after: string | undefined;
  let size = 0;
  while (size < limit) {
    const url = new URL(endpoint);
    url.searchParams.set("limit", String(Math.min(25, limit - size)));
    if (after) {
      url.searchParams.set("after", after);
    }
    const page = yield* fetchInsightsJson(schema, url, token, provider);
    size = yield* collect(page);
    if (size >= limit || !page.paging?.next) {
      return;
    }
    after = page.paging.cursors?.after;
    if (
      !after?.trim() ||
      cursors.has(after) ||
      cursors.size + 1 >= maxMediaPages
    ) {
      return yield* providerError(
        "Incomplete " + provider + " media ranking",
        false
      );
    }
    cursors.add(after);
  }
});
