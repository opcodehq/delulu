import { AnalyticsProviderError } from "@delulu/core/domain/analytics";
import { Effect, Schema } from "effect";

const threadsPath = /^\/v1\.0\/\d+\/(threads|threads_insights|insights)$/;
export const providerError = (message: string, retryable: boolean) =>
  new AnalyticsProviderError({ message, retryable });

export const fetchInsightsJson = Effect.fn("LiveInsights.fetchJson")(function* <
  A,
  I,
>(
  schema: Schema.Codec<A, I>,
  url: URL,
  accessToken: string,
  provider: "Instagram" | "YouTube" | "Threads" = "Instagram"
) {
  const allowed =
    provider === "Threads"
      ? url.origin === "https://graph.threads.net" &&
        threadsPath.test(url.pathname)
      : provider === "Instagram"
        ? url.origin === "https://graph.instagram.com"
        : (url.origin === "https://youtubeanalytics.googleapis.com" &&
            url.pathname === "/v2/reports") ||
          (url.origin === "https://www.googleapis.com" &&
            url.pathname === "/youtube/v3/videos");
  if (!allowed) {
    return yield* providerError(
      "Invalid " + provider + " insights destination",
      false
    );
  }
  const response = yield* Effect.tryPromise({
    try: (signal) =>
      fetch(url, {
        headers: { Authorization: "Bearer " + accessToken },
        redirect: "error",
        signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
      }),
    catch: () => providerError(provider + " insights request failed", true),
  });
  if (!response.ok) {
    yield* Effect.promise(
      () => response.body?.cancel().catch(() => undefined) ?? Promise.resolve()
    );
    return yield* providerError(
      provider + " insights returned HTTP " + response.status,
      response.status === 429 || response.status >= 500
    );
  }
  const json = yield* Effect.tryPromise({
    try: () => response.json(),
    catch: (cause) =>
      providerError(
        provider + " insights returned an unreadable response",
        !(cause instanceof SyntaxError)
      ),
  });
  return yield* Schema.decodeUnknownEffect(schema)(json).pipe(
    Effect.mapError(() =>
      providerError(provider + " insights returned an invalid response", false)
    )
  );
});
