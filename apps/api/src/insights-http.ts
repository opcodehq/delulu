import {
  FACEBOOK_GRAPH_VERSION,
  FARCASTER_API_BASE,
  linkedinHeaders,
} from "@delulu/connections";
import { AnalyticsProviderError } from "@delulu/core/domain/analytics";
import { Effect, Schema } from "effect";

const pinterestPath =
  /^\/v5\/(user_account(\/analytics(\/top_pins)?)?|pins\/\d+)$/;
const threadsPath = /^\/v1\.0\/\d+\/(threads|threads_insights|insights)$/;
const facebookPath = /^\d+\/(insights|published_posts)$/;
const xPath = /^\/2\/(users\/(me|[1-9]\d{0,19}\/tweets)|tweets\/analytics)$/;
const googleBusinessPath =
  /^\/v1\/locations\/\d+:fetchMultiDailyMetricsTimeSeries$/;
const destinations = {
  Farcaster: (url: URL) =>
    url.origin + url.pathname === FARCASTER_API_BASE + "/casts/",
  Bluesky: (url: URL) =>
    url.origin === "https://public.api.bsky.app" &&
    url.pathname === "/xrpc/app.bsky.feed.getPosts",
  TikTok: (url: URL) =>
    url.origin === "https://open.tiktokapis.com" &&
    (url.pathname === "/v2/user/info/" || url.pathname === "/v2/video/list/"),
  GoogleBusiness: (url: URL) =>
    url.origin === "https://businessprofileperformance.googleapis.com" &&
    googleBusinessPath.test(url.pathname),
  X: (url: URL) =>
    url.origin === "https://api.x.com" && xPath.test(url.pathname),
  LinkedIn: (url: URL) =>
    url.origin === "https://api.linkedin.com" &&
    [
      "/rest/organizationalEntityShareStatistics",
      "/rest/memberCreatorPostAnalytics",
      "/v2/userinfo",
    ].includes(url.pathname),
  Facebook: (url: URL) =>
    url.origin === "https://graph.facebook.com" &&
    url.pathname.startsWith(`/${FACEBOOK_GRAPH_VERSION}/`) &&
    facebookPath.test(url.pathname.slice(FACEBOOK_GRAPH_VERSION.length + 2)),
  Pinterest: (url: URL) =>
    url.origin === "https://api.pinterest.com" &&
    pinterestPath.test(url.pathname),
  Threads: (url: URL) =>
    url.origin === "https://graph.threads.net" &&
    threadsPath.test(url.pathname),
  Instagram: (url: URL) => url.origin === "https://graph.instagram.com",
  YouTube: (url: URL) =>
    (url.origin === "https://youtubeanalytics.googleapis.com" &&
      url.pathname === "/v2/reports") ||
    (url.origin === "https://www.googleapis.com" &&
      url.pathname === "/youtube/v3/videos"),
};
export const providerError = (message: string, retryable: boolean) =>
  new AnalyticsProviderError({ message, retryable });

export const fetchInsightsJson = Effect.fn("LiveInsights.fetchJson")(function* <
  A,
  I,
>(
  schema: Schema.Codec<A, I>,
  url: URL,
  accessToken: string | null,
  provider: keyof typeof destinations = "Instagram",
  onNotFound?: () => A,
  videoPage?: { cursor: number; max_count: number }
) {
  const videoList = provider === "TikTok" && url.pathname === "/v2/video/list/";
  const allowed =
    destinations[provider](url) &&
    videoList === Boolean(videoPage) &&
    (provider === "Bluesky") === (accessToken === null);
  if (!allowed) {
    return yield* providerError(
      "Invalid " + provider + " insights destination",
      false
    );
  }
  const headers: Record<string, string> =
    accessToken === null
      ? {}
      : provider === "Farcaster"
        ? { "x-api-key": accessToken }
        : provider === "LinkedIn" && url.pathname.startsWith("/rest/")
          ? linkedinHeaders(accessToken)
          : { Authorization: "Bearer " + accessToken };
  if (videoPage) {
    headers["Content-Type"] = "application/json";
  }
  const response = yield* Effect.tryPromise({
    try: (signal) =>
      fetch(url, {
        headers,
        ...(videoPage
          ? { method: "POST", body: JSON.stringify(videoPage) }
          : {}),
        redirect: "manual",
        signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
      }),
    catch: () => providerError(provider + " insights request failed", true),
  });
  if (!response.ok) {
    yield* Effect.promise(
      () => response.body?.cancel().catch(() => undefined) ?? Promise.resolve()
    );
    if (response.status === 404 && onNotFound) {
      return onNotFound();
    }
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
