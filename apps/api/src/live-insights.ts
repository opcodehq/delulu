import {
  ConnectionStore,
  ensureFreshToken,
  networkError,
} from "@delulu/connections";
import { TokenCipher } from "@delulu/core";
import {
  type AnalyticsProviderError,
  InsightMedia,
  type InsightPeriod,
} from "@delulu/core/domain/analytics";
import { makePostgresConnectionStore } from "@delulu/db";
import { LiveInsightsProvider } from "@delulu/services";
import { DateTime, Effect, Layer, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { fetchInsightsJson, providerError } from "./insights-http";
import {
  MetricsResponse,
  mediaTotals,
  reportingWindows,
  summarizePeriod,
} from "./instagram-period";
import { youtubePeriod, youtubeVideos } from "./youtube-insights";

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
  readonly profileId: string;
  readonly accessToken: string;
}

export const instagramPeriod = Effect.fn("Instagram.period")(function* (
  connection: ConnectionCredentials,
  request: { since: string; until: string }
) {
  const today = yield* DateTime.now;
  const oldest = DateTime.formatIsoDateUtc(
    DateTime.subtract(today, { days: 90 })
  );
  if (request.since < oldest) {
    return summarizePeriod(request.since, request.until, []);
  }
  const windows = yield* Effect.forEach(
    reportingWindows(request.since, request.until),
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
        const totals = yield* load(
          "views,reach,total_interactions,profile_views",
          "total_value"
        );
        const daily = yield* load("reach,follower_count", "time_series");
        return [...totals.data, ...daily.data];
      })
  );
  return summarizePeriod(request.since, request.until, windows);
});

export const recentInstagramMedia = Effect.fn("Instagram.recentMedia")(
  function* (connection: ConnectionCredentials, limit: number) {
    const items = new Map<string, typeof MediaItem.Type>();
    const cursors = new Set<string>();
    let after: string | undefined;
    for (let page = 0; page < 10 && items.size < limit; page++) {
      const url = new URL(
        API_BASE + "/" + encodeURIComponent(connection.profileId) + "/media"
      );
      url.searchParams.set(
        "fields",
        "id,caption,media_type,timestamp,permalink"
      );
      url.searchParams.set("limit", String(Math.min(25, limit - items.size)));
      if (after) {
        url.searchParams.set("after", after);
      }
      const media = yield* fetchInsightsJson(
        MediaResponse,
        url,
        connection.accessToken
      );
      for (const item of media.data) {
        if (items.size >= limit) {
          break;
        }
        if (item.id) {
          items.set(item.id, item);
        }
      }
      after = media.paging?.cursors?.after;
      if (!(media.paging?.next && after) || cursors.has(after)) {
        break;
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
              "Invalid Instagram publication time",
              false
            );
          }
          const url = new URL(
            API_BASE + "/" + encodeURIComponent(item.id) + "/insights"
          );
          url.searchParams.set("metric", MEDIA_METRICS);
          const metrics = yield* fetchInsightsJson(
            MetricsResponse,
            url,
            connection.accessToken
          );
          return InsightMedia.make({
            id: item.id,
            caption: item.caption ?? null,
            mediaType: item.media_type,
            permalink: item.permalink ?? null,
            publishedAt: DateTime.formatIso(published.value),
            ...mediaTotals(metrics.data),
          });
        }),
      { concurrency: 5 }
    );
  }
);

/** Worker-safe live insights adapter. Provider calls are cached by AnalyticsService. */
export const LiveInsightsProviderLive = Layer.effect(
  LiveInsightsProvider,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const cipher = yield* TokenCipher;

    const store = yield* makePostgresConnectionStore;
    const refreshYouTube = Effect.fn("LiveInsights.refreshYouTube")(function* (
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
          AND workspace_id=${workspaceId} AND xmin::text=${revision} AND platform='YOUTUBE'
          AND metadata->>'youtubeAnalytics'='true' AND disconnected_at IS NULL FOR UPDATE`.pipe(
                Effect.mapError(() =>
                  networkError("YouTube", "check analytics grant")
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
                ? "YouTube token renewal failed"
                : "Reconnect YouTube to renew analytics access.",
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
        profileId: string;
        accessToken: string;
        cipherVersion: "v1";
      }>`SELECT platform, profile_id, access_token, cipher_version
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
      if (row.platform !== "INSTAGRAM" && row.platform !== "YOUTUBE") {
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
      return { platform: row.platform, profileId: row.profileId, accessToken };
    });

    const fetchPeriod = Effect.fn("LiveInsights.fetchPeriod")(
      function* (
        request
      ): Effect.fn.Return<typeof InsightPeriod.Type, AnalyticsProviderError> {
        const connection = yield* credentials(
          request.workspaceId,
          request.connectionId,
          request.revision
        );
        if (connection.platform === "YOUTUBE") {
          return yield* youtubePeriod(connection, request);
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
        return yield* recentInstagramMedia(connection, request.limit);
      }
    );

    return LiveInsightsProvider.of({
      refreshYouTube,
      fetchPeriod,
      fetchRecentMedia,
    });
  })
);
