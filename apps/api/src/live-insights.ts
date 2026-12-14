import {
  ConnectionStore,
  ensureFreshToken,
  networkError,
} from "@delulu/connections";
import { TokenCipher } from "@delulu/core";
import {
  type AnalyticsProviderError,
  accountHistoryStart,
  InsightMedia,
  type InsightPeriod,
} from "@delulu/core/domain/analytics";
import { makePostgresConnectionStore } from "@delulu/db";
import { insightRefreshGrant, LiveInsightsProvider } from "@delulu/services";
import { DateTime, Effect, Layer, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { blueskyPeriod } from "./bluesky-insights";
import { facebookPeriod, facebookPosts } from "./facebook-insights";
import { farcasterPeriod } from "./farcaster-insights";
import { googleBusinessPeriod } from "./google-business-insights";
import { fetchInsightsJson, providerError } from "./insights-http";
import { linkedinPeriod, linkedinPosts } from "./linkedin-insights";
import {
  MetricsResponse,
  mediaTotals,
  reportingWindows,
  summarizePeriod,
} from "./meta-period";
import { pinterestPeriod, pinterestPins } from "./pinterest-insights";
import {
  THREADS_BASE,
  THREADS_METRICS,
  threadsMediaTotals,
  threadsPeriod,
} from "./threads-insights";
import { tiktokPeriod } from "./tiktok-insights";
import { xPeriod } from "./x-insights";
import { youtubePeriod, youtubeVideos } from "./youtube-insights";

const maxMediaPages = 10;
const instagramPost =
  /^\/(?:[A-Za-z0-9_.-]+\/)?(?:p|reel|tv)\/[A-Za-z0-9_-]+\/?$/;
const threadsPost = /^\/@[A-Za-z0-9_.-]+\/post\/[A-Za-z0-9_-]+\/?$/;
function metaPermalink(raw: string | undefined, threads: boolean) {
  if (!(raw && URL.canParse(raw))) {
    return null;
  }
  const url = new URL(raw);
  if (url.protocol !== "https:" || url.username || url.password || url.port) {
    return null;
  }
  const host = url.hostname.startsWith("www.")
    ? url.hostname.slice(4)
    : url.hostname;
  const direct = threads
    ? (host === "threads.net" || host === "threads.com") &&
      threadsPost.test(url.pathname)
    : host === "instagram.com" && instagramPost.test(url.pathname);
  return direct ? url.origin + url.pathname : null;
}

const threadsId = /^\d+$/;
const API_BASE = "https://graph.instagram.com/v24.0";
const MEDIA_METRICS = [
  "views",
  "reach",
  "likes",
  "comments",
  "saved",
  "shares",
  "total_interactions",
].join(",");

const MediaItem = Schema.Struct({
  id: Schema.String,
  caption: Schema.optional(Schema.String),
  text: Schema.optional(Schema.String),
  owner: Schema.optional(Schema.Struct({ id: Schema.String })),
  media_type: Schema.String,
  timestamp: Schema.String,
  permalink: Schema.optional(Schema.String),
});
const MediaResponse = Schema.Struct({
  data: Schema.Array(MediaItem),
  paging: Schema.optional(
    Schema.Struct({
      next: Schema.optional(Schema.String),
      cursors: Schema.optional(
        Schema.Struct({ after: Schema.optional(Schema.String) })
      ),
    })
  ),
});

interface ConnectionCredentials {
  readonly platform?: string;
  readonly targetType?: string | null;
  readonly profileId: string;
  readonly accessToken: string;
}

export const instagramPeriod = Effect.fn("Instagram.period")(function* (
  connection: ConnectionCredentials,
  request: { since: string; until: string }
) {
  const today = yield* DateTime.now;
  const oldest = accountHistoryStart(today);
  const availableSince = request.since < oldest ? oldest : request.since;
  const windows = yield* Effect.forEach(
    reportingWindows(availableSince, request.until),
    (window) =>
      Effect.gen(function* () {
        const load = (metric: string, type: "total_value" | "time_series") => {
          const url = new URL(
            API_BASE +
              "/" +
              encodeURIComponent(connection.profileId) +
              "/insights"
          );
          url.searchParams.set("metric", metric);
          url.searchParams.set("metric_type", type);
          url.searchParams.set("period", "day");
          url.searchParams.set(
            "since",
            String(Date.parse(window.since) / 1000)
          );
          url.searchParams.set(
            "until",
            String(Date.parse(window.until) / 1000)
          );
          return fetchInsightsJson(
            MetricsResponse,
            url,
            connection.accessToken
          );
        };
        // A clipped comparison can show daily observations, never a full total.
        const totals =
          availableSince > request.since
            ? []
            : (yield* load(
                "views,reach,total_interactions,profile_views",
                "total_value"
              )).data;
        const daily = yield* load("reach,follower_count", "time_series");
        return [...totals, ...daily.data];
      })
  );
  return summarizePeriod(request.since, request.until, windows, availableSince);
});

export const recentMetaMedia = Effect.fn("Meta.recentMedia")(function* (
  connection: ConnectionCredentials,
  requestedLimit: number
) {
  const threads = connection.platform === "THREADS";
  const provider = threads ? "Threads" : "Instagram";
  const base = threads ? THREADS_BASE : API_BASE;
  const limit = threads ? Math.min(10, requestedLimit) : requestedLimit;
  const items = new Map<string, typeof MediaItem.Type>();
  const cursors = new Set<string>();
  let after: string | undefined;
  for (let page = 0; page < maxMediaPages && items.size < limit; page++) {
    const url = new URL(
      base +
        "/" +
        encodeURIComponent(connection.profileId) +
        (threads ? "/threads" : "/media")
    );
    url.searchParams.set(
      "fields",
      threads
        ? "id,text,owner,media_type,timestamp,permalink"
        : "id,caption,media_type,timestamp,permalink"
    );
    url.searchParams.set("limit", String(Math.min(25, limit - items.size)));
    if (after) {
      url.searchParams.set("after", after);
    }
    const media = yield* fetchInsightsJson(
      MediaResponse,
      url,
      connection.accessToken,
      provider
    );
    for (const item of media.data) {
      if (items.size >= limit) {
        break;
      }
      if (
        threads &&
        (item.owner?.id !== connection.profileId || !threadsId.test(item.id))
      ) {
        return yield* providerError("Unexpected Threads post identity", false);
      }
      const previous = items.get(item.id);
      if (
        !item.id.trim() ||
        (previous &&
          (previous.media_type !== item.media_type ||
            Date.parse(previous.timestamp) !== Date.parse(item.timestamp)))
      ) {
        return yield* providerError(
          "Invalid " + provider + " media identity",
          false
        );
      }
      items.set(item.id, item);
    }
    if (items.size >= limit || !media.paging?.next) {
      break;
    }
    // A partial sample cannot support the advertised ranking. Never follow a
    // provider-supplied URL or cache a stalled walk as a successful report.
    after = media.paging.cursors?.after;
    if (!after?.trim() || cursors.has(after) || page + 1 === maxMediaPages) {
      return yield* providerError(
        "Incomplete " + provider + " media ranking",
        false
      );
    }
    cursors.add(after);
  }
  return yield* Effect.forEach(
    [...items.values()],
    (item) =>
      Effect.gen(function* () {
        const published = DateTime.make(item.timestamp);
        if (published._tag === "None") {
          return yield* providerError(
            "Invalid " + provider + " publication time",
            false
          );
        }
        const url = new URL(
          base + "/" + encodeURIComponent(item.id) + "/insights"
        );
        url.searchParams.set(
          "metric",
          threads ? THREADS_METRICS : MEDIA_METRICS
        );
        const metrics = yield* fetchInsightsJson(
          MetricsResponse,
          url,
          connection.accessToken,
          provider
        );
        return InsightMedia.make({
          id: item.id,
          caption: (threads ? item.text : item.caption) ?? null,
          mediaType: item.media_type,
          permalink: metaPermalink(item.permalink, threads),
          publishedAt: DateTime.formatIso(published.value),
          ...(threads
            ? yield* threadsMediaTotals(metrics.data)
            : mediaTotals(metrics.data)),
        });
      }),
    { concurrency: 5 }
  );
});

/** Worker-safe live insights adapter. Provider calls are cached by AnalyticsService. */
export const LiveInsightsProviderLive = Layer.effect(
  LiveInsightsProvider,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const cipher = yield* TokenCipher;

    const store = yield* makePostgresConnectionStore;
    const refreshGrant = Effect.fn("LiveInsights.refreshGrant")(function* (
      workspaceId: string,
      connectionId: string,
      revision: string
    ) {
      if (!store.withTokenRefreshLock) {
        return yield* providerError("Token refresh unavailable", true);
      }
      // Lock in the same order as publishing. A waiting reader must not rotate
      // a grant that has already changed, moved or been disconnected.
      yield* store
        .withTokenRefreshLock(
          connectionId,
          Effect.gen(function* () {
            const rows =
              yield* sql`SELECT id FROM connections WHERE id=${connectionId}
          AND workspace_id=${workspaceId} AND xmin::text=${revision} AND ${insightRefreshGrant(sql)} AND disconnected_at IS NULL FOR UPDATE`.pipe(
                Effect.mapError(() =>
                  networkError("Analytics", "check analytics grant")
                )
              );
            if (rows.length === 0) {
              return;
            }
            yield* ensureFreshToken(connectionId).pipe(
              Effect.provideService(ConnectionStore, {
                ...store,
                withTokenRefreshLock: undefined,
              })
            );
          })
        )
        .pipe(
          Effect.mapError((error) =>
            providerError(
              error.retryable
                ? "Analytics token renewal failed"
                : "Reconnect the account to renew analytics access.",
              error.retryable
            )
          )
        );
    });
    const credentials = Effect.fn("LiveInsights.credentials")(function* (
      workspaceId: string,
      connectionId: string,
      revision: string
    ): Effect.fn.Return<ConnectionCredentials, AnalyticsProviderError> {
      const rows = yield* sql<{
        platform: string;
        targetType: string | null;
        profileId: string;
        accessToken: string;
        cipherVersion: "v1";
      }>`SELECT platform, profile_id, CASE WHEN platform='BLUESKY' THEN '' ELSE access_token END AS access_token, cipher_version, metadata->>'linkedinTargetType' AS target_type
          FROM connections WHERE id = ${connectionId} AND disconnected_at IS NULL
            AND workspace_id = ${workspaceId} AND xmin::text=${revision}`.pipe(
        Effect.mapError(() =>
          providerError("Unable to load the insights connection", true)
        )
      );
      const row = rows[0];
      if (!row) {
        return yield* providerError("Insights connection was not found", false);
      }
      if (row.platform === "BLUESKY") {
        return {
          platform: row.platform,
          profileId: row.profileId,
          accessToken: "",
        };
      }
      if (
        row.platform !== "FARCASTER" &&
        row.platform !== "GOOGLE_BUSINESS" &&
        row.platform !== "TIKTOK" &&
        row.platform !== "TWITTER" &&
        row.platform !== "LINKEDIN" &&
        row.platform !== "INSTAGRAM" &&
        row.platform !== "YOUTUBE" &&
        row.platform !== "THREADS" &&
        row.platform !== "PINTEREST" &&
        row.platform !== "FACEBOOK"
      ) {
        return yield* providerError(
          `Live insights are not supported for ${row.platform}`,
          false
        );
      }
      const accessToken = yield* cipher
        .decrypt({
          ciphertext: row.accessToken,
          cipherVersion: row.cipherVersion,
        })
        .pipe(
          Effect.mapError(() =>
            providerError("Unable to decrypt the insights credential", false)
          )
        );
      return {
        targetType: row.targetType,
        platform: row.platform,
        profileId: row.profileId,
        accessToken,
      };
    });

    const fetchPeriod = Effect.fn("LiveInsights.fetchPeriod")(
      function* (
        request
      ): Effect.fn.Return<
        | typeof InsightPeriod.Type
        | { period: InsightPeriod; media: readonly InsightMedia[] },
        AnalyticsProviderError
      > {
        const connection = yield* credentials(
          request.workspaceId,
          request.connectionId,
          request.revision
        );
        if (connection.platform === "FARCASTER") {
          return yield* farcasterPeriod(connection, request);
        }
        if (connection.platform === "BLUESKY") {
          return yield* blueskyPeriod(connection.profileId, request);
        }
        if (connection.platform === "TWITTER") {
          return yield* xPeriod(connection, request);
        }
        if (connection.platform === "TIKTOK") {
          return yield* tiktokPeriod(connection, request);
        }
        if (connection.platform === "GOOGLE_BUSINESS") {
          return {
            period: yield* googleBusinessPeriod(connection, request),
            media: [],
          };
        }
        if (connection.platform === "YOUTUBE") {
          return yield* youtubePeriod(connection, request);
        }
        if (connection.platform === "LINKEDIN") {
          return yield* linkedinPeriod(connection, request);
        }
        if (connection.platform === "THREADS") {
          return yield* threadsPeriod(connection, request);
        }
        if (connection.platform === "PINTEREST") {
          return yield* pinterestPeriod(connection, request);
        }
        if (connection.platform === "FACEBOOK") {
          return yield* facebookPeriod(connection, request);
        }
        return yield* instagramPeriod(connection, request);
      }
    );

    const fetchRecentMedia = Effect.fn("LiveInsights.fetchRecentMedia")(
      function* (
        request
      ): Effect.fn.Return<
        readonly (typeof InsightMedia.Type)[],
        AnalyticsProviderError
      > {
        const connection = yield* credentials(
          request.workspaceId,
          request.connectionId,
          request.revision
        );
        if (connection.platform === "YOUTUBE") {
          return yield* youtubeVideos(connection, request);
        }
        if (connection.platform === "LINKEDIN") {
          return yield* linkedinPosts(connection, request.deliveries ?? []);
        }

        if (connection.platform === "PINTEREST") {
          return yield* pinterestPins(connection, request);
        }
        if (connection.platform === "FACEBOOK") {
          return yield* facebookPosts(connection);
        }
        if (
          connection.platform === "FARCASTER" ||
          connection.platform === "BLUESKY" ||
          connection.platform === "TWITTER" ||
          connection.platform === "TIKTOK"
        ) {
          return yield* providerError(
            "Rankings require a period report",
            false
          );
        }
        if (connection.platform === "GOOGLE_BUSINESS") {
          return [];
        }
        return yield* recentMetaMedia(connection, request.limit);
      }
    );

    return LiveInsightsProvider.of({
      get xAnalyticsEnabled() {
        return process.env.X_ANALYTICS_ENABLED === "true";
      },
      refreshGrant,
      fetchPeriod,
      fetchRecentMedia,
    });
  })
);
