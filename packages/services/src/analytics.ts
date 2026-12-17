import { NotFoundError } from "@delulu/contracts";
import {
  AnalyticsProviderError,
  accountHistoryStart,
  calculatePublishingStreak,
  compareInsightTotals,
  InsightMedia,
  InsightPeriod,
  type LiveInsights,
  WorkspaceOperationalStats,
} from "@delulu/core/domain/analytics";
import { Context, DateTime, Effect, Layer, Option, Schema } from "effect";
import { SqlClient, SqlSchema } from "effect/sql";
import {
  AnalyticsCache,
  insightPeriodCacheKey,
  operationalStatsCacheKey,
  operationalStatsVersionKey,
  recentMediaCacheKey,
} from "./analytics-cache";

import { sha256Hex } from "./crypto";
import { JobService } from "./jobs";
import { WorkspaceWebhookConfig } from "./workspace-webhooks";

const EDGE_STATS_TTL_SECONDS = 30;
const INSIGHTS_FRESH_SECONDS = 60 * 60;
const INSIGHTS_STALE_RETENTION_SECONDS = 24 * 60 * 60;

// Validate the serialized sample time independently of the storage TTL.
function withinInsightAge(
  timestamp: string,
  now: DateTime.Utc,
  seconds: number
) {
  const sampled = Date.parse(timestamp);
  const age = DateTime.toEpochMillis(now) - sampled;
  return (
    age >= 0 &&
    age < seconds * 1000 &&
    new Date(sampled).toISOString() === timestamp
  );
}

const CachedStats = Schema.Struct({ value: WorkspaceOperationalStats });
const rankMedia = (items: readonly InsightMedia[]) =>
  [...items]
    .sort((left, right) => (right.engagements ?? -1) - (left.engagements ?? -1))
    .slice(0, 10);
const CachedInsightPeriod = Schema.Struct({
  key: Schema.String,
  media: Schema.optional(Schema.Array(InsightMedia)),
  value: InsightPeriod,
  cachedAt: Schema.String,
});
const CachedRecentMedia = Schema.Struct({
  key: Schema.String,
  value: Schema.Array(InsightMedia),
  cachedAt: Schema.String,
});

const decodeJson = <A, I>(
  schema: Schema.Codec<A, I>,
  raw: string
): A | null => {
  const result = Schema.decodeUnknownOption(Schema.fromJsonString(schema))(raw);
  return Option.getOrNull(result);
};

function isReportingDay(day: string) {
  if (day.length !== 10) {
    return false;
  }
  const time = Date.parse(day);
  return (
    Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === day
  );
}

const validCount = (value: number | null) =>
  value === null || (Number.isSafeInteger(value) && value >= 0);

function validCounts(values: InsightPeriod["totals"] | InsightMedia) {
  return (
    validCount(values.impressions) &&
    validCount(values.reach) &&
    validCount(values.engagements) &&
    (!("profileViews" in values) ||
      (validCount(values.profileViews) && validCount(values.followersGained)))
  );
}

function validRanking(items: readonly InsightMedia[]) {
  const ids = new Set<string>();
  for (const item of items) {
    if (
      !item.id.trim() ||
      ids.has(item.id) ||
      !Number.isFinite(Date.parse(item.publishedAt)) ||
      !validCounts(item)
    ) {
      return false;
    }
    ids.add(item.id);
  }
  return true;
}

const invalidRanking = () =>
  new AnalyticsProviderError({
    message: "The provider returned invalid post metrics.",
    retryable: false,
  });

function matchesPeriod(period: InsightPeriod, request: InsightPeriodRequest) {
  return (
    validCounts(period.totals) &&
    period.since === request.since &&
    period.until === request.until &&
    period.points.every(
      (point, index, points) =>
        validCounts(point) &&
        isReportingDay(point.date) &&
        point.date >= request.since &&
        point.date < request.until &&
        (index === 0 || points[index - 1]!.date < point.date)
    )
  );
}

export interface InsightPeriodRequest {
  readonly historyStart?: string | null;
  readonly deliveries?: readonly { id: string; publishedAt: string }[];
  readonly revision: string;
  readonly workspaceId: string;
  readonly connectionId: string;
  readonly since: string;
  readonly until: string;
}

const deliveryCacheSuffix = (deliveries: InsightPeriodRequest["deliveries"]) =>
  deliveries
    ? Effect.promise(
        async () => ":" + (await sha256Hex(JSON.stringify(deliveries)))
      )
    : Effect.succeed("");

const pacific = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/Los_Angeles",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

export function reportingRange(now: Date, days: number, usePacific: boolean) {
  const until = usePacific
    ? pacific.format(now)
    : now.toISOString().slice(0, 10);
  const offset = (n: number) =>
    new Date(Date.parse(until) - n * 86_400_000).toISOString().slice(0, 10);
  return { until, since: offset(days), previousSince: offset(2 * days) };
}

// Used for the initial read and the revision check under the token refresh lock.
export const insightRefreshGrant = (sql: SqlClient.SqlClient) => sql`(
 platform='PINTEREST'
 OR (platform IN ('LINKEDIN','TWITTER','GOOGLE_BUSINESS') AND refresh_token IS NOT NULL)
 OR (platform='YOUTUBE' AND metadata->>'youtubeAnalytics' = 'true')
 OR (platform='TIKTOK' AND metadata->>'tiktokAnalytics' = 'true')
)`;
const reconnectMessages: Readonly<Record<string, string>> = {
  LINKEDIN: "Reconnect LinkedIn to renew reporting access.",
  GOOGLE_BUSINESS:
    "Reconnect Google Business Profile to renew location access.",
  TIKTOK: "Reconnect TikTok with video list access to view video reports.",
  TWITTER: "Reconnect X to renew reporting access.",
  YOUTUBE: "Reconnect YouTube with analytics access to view channel reports.",
  PINTEREST: "Reconnect Pinterest to view Pin reports.",
};
const unavailable = {
  impressions: "Unavailable",
  engagements: "Unavailable",
  reach: "Unavailable",
  followersGained: "Unavailable",
  profileViews: "Unavailable",
};
const reports: Readonly<
  Record<
    string,
    Pick<LiveInsights["reporting"], "timeZone" | "definitions" | "ranking">
  >
> = {
  FACEBOOK: {
    timeZone: "America/Los_Angeles",
    definitions: {
      impressions: "Page content views including Stories and ads",
      engagements: "Page post engagements",
      followersGained: "New follows",
      reach: "Daily unique media viewers",
      profileViews: "Page profile views",
    },
    ranking: "Lifetime reactions among the 10 most recent published Page posts",
  },
  INSTAGRAM: {
    timeZone: "UTC",
    definitions: {
      impressions: "Views",
      engagements: "Total interactions",
      followersGained: "Followers gained",
      reach: "Unique accounts reached",
      profileViews: "Profile views",
    },
    ranking: "Lifetime interactions among the 50 most recent posts",
  },
  YOUTUBE: {
    timeZone: "America/Los_Angeles",
    definitions: {
      ...unavailable,
      impressions: "Views",
      engagements: "Likes, comments and shares",
      followersGained: "Subscribers gained",
    },
    ranking:
      "Interactions among the 50 most viewed videos in the selected period",
  },
  THREADS: {
    timeZone: "America/Los_Angeles",
    definitions: {
      ...unavailable,
      engagements: "Likes, top-level replies, reposts and quotes",
      profileViews: "Profile views",
    },
    ranking: "Lifetime interactions among the 10 most recent posts",
  },
  GOOGLE_BUSINESS: {
    timeZone: "UTC",
    definitions: {
      ...unavailable,
      impressions: "Desktop and mobile impressions across Maps and Search",
      engagements: "Website clicks, call clicks and direction requests",
    },
    ranking:
      "Post rankings are unavailable for Google Business Profile locations",
  },
  TIKTOK: {
    timeZone: "UTC",
    definitions: {
      ...unavailable,
      impressions:
        "Lifetime views of public videos grouped by publication date",
      engagements:
        "Lifetime likes, comments and shares grouped by publication date",
    },
    ranking:
      "Lifetime interactions on up to 100 public videos published during the period",
  },
  TWITTER: {
    timeZone: "UTC",
    definitions: {
      ...unavailable,
      impressions:
        "Impressions across up to 100 recent X posts, excluding reposts",
      engagements: "X engagements across the same posts",
    },
    ranking:
      "Period engagements on up to 100 recent X posts, excluding reposts",
  },
  FARCASTER: {
    timeZone: "UTC",
    definitions: {
      ...unavailable,
      engagements:
        "Lifetime likes, replies and recasts grouped by UTC workspace delivery date",
    },
    ranking:
      "Lifetime interactions on up to 25 recent casts delivered by this workspace per period",
  },
  BLUESKY: {
    timeZone: "UTC",
    definitions: {
      ...unavailable,
      engagements:
        "Lifetime likes, replies, reposts and quotes grouped by UTC workspace delivery date",
    },
    ranking:
      "Lifetime interactions on up to 25 recent workspace posts per period, using the first post of each thread",
  },
  LINKEDIN: {
    timeZone: "UTC",
    definitions: {
      ...unavailable,
      impressions: "Post impressions",
      engagements: "Reactions or Page likes, comments and shares",
    },
    ranking:
      "Lifetime interactions on the five most recent posts published through this workspace",
  },
  PINTEREST: {
    timeZone: "UTC",
    definitions: {
      ...unavailable,
      impressions: "Organic Pin impressions",
      engagements: "Organic Pin engagements",
    },
    ranking: "Top 10 Pins by organic engagements in the selected period",
  },
};

/** Implemented by the Worker using the connection's granted permissions. */
export class LiveInsightsProvider extends Context.Service<
  LiveInsightsProvider,
  {
    readonly xAnalyticsEnabled: boolean;
    readonly refreshGrant: (
      workspaceId: string,
      connectionId: string,
      revision: string
    ) => Effect.Effect<void, AnalyticsProviderError>;
    readonly fetchPeriod: (
      request: InsightPeriodRequest
    ) => Effect.Effect<
      InsightPeriod | { period: InsightPeriod; media: readonly InsightMedia[] },
      AnalyticsProviderError
    >;
    readonly fetchRecentMedia: (
      request: InsightPeriodRequest & {
        readonly limit: number;
      }
    ) => Effect.Effect<readonly InsightMedia[], AnalyticsProviderError>;
  }
>()("@delulu/services/LiveInsightsProvider") {}

const StatsRow = Schema.Struct({
  statsVersion: Schema.NumberFromString,
  totalPosts: Schema.NumberFromString,
  drafts: Schema.NumberFromString,
  pendingReview: Schema.NumberFromString,
  scheduled: Schema.NumberFromString,
  publishing: Schema.NumberFromString,
  published: Schema.NumberFromString,
  partiallyFailed: Schema.NumberFromString,
  failed: Schema.NumberFromString,
  scheduledNextSevenDays: Schema.NumberFromString,
  publishedLastThirtyDays: Schema.NumberFromString,
  publishedDates: Schema.Array(Schema.String),
});

export class AnalyticsService extends Context.Service<
  AnalyticsService,
  {
    readonly operational: (
      workspaceId: string
    ) => Effect.Effect<WorkspaceOperationalStats, NotFoundError>;
    readonly insights: (input: {
      readonly workspaceId: string;
      readonly connectionId: string;
      readonly windowDays: number;
    }) => Effect.Effect<LiveInsights, NotFoundError | AnalyticsProviderError>;
    readonly invalidate: (workspaceId: string) => Effect.Effect<number>;
  }
>()("@delulu/services/AnalyticsService") {
  static readonly layer = Layer.effect(
    AnalyticsService,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const cache = yield* AnalyticsCache;
      const provider = yield* LiveInsightsProvider;
      const jobs = yield* JobService;

      const findStats = SqlSchema.findOneOption({
        Request: Schema.String,
        Result: StatsRow,
        execute: (workspaceId) => sql`
          SELECT w.stats_version::text AS stats_version,
            count(p.id)::text AS total_posts,
            count(*) FILTER (WHERE p.status = 'draft')::text AS drafts,
            count(*) FILTER (WHERE p.status = 'pending_review')::text AS pending_review,
            count(*) FILTER (WHERE p.status = 'scheduled')::text AS scheduled,
            count(*) FILTER (WHERE p.status = 'publishing')::text AS publishing,
            count(*) FILTER (WHERE p.status = 'published')::text AS published,
            count(*) FILTER (WHERE p.status = 'partially_failed')::text AS partially_failed,
            count(*) FILTER (WHERE p.status = 'failed')::text AS failed,
            count(*) FILTER (WHERE p.status = 'scheduled' AND EXISTS (
              SELECT 1 FROM post_targets pt WHERE pt.post_id = p.id AND pt.superseded_at IS NULL
                AND pt.scheduled_at >= now() AND pt.scheduled_at < now() + interval '7 days'
            ))::text AS scheduled_next_seven_days,
            count(*) FILTER (WHERE p.published_at >= now() - interval '30 days')::text AS published_last_thirty_days
            , COALESCE(json_agg(DISTINCT to_char(p.published_at AT TIME ZONE 'UTC', 'YYYY-MM-DD'))
                FILTER (WHERE p.published_at IS NOT NULL), '[]'::json) AS published_dates
          FROM workspaces w LEFT JOIN posts p ON p.workspace_id = w.id AND p.deleted_at IS NULL
          WHERE w.id = ${workspaceId} AND w.deleted_at IS NULL
          GROUP BY w.id, w.stats_version`,
      });

      const operational = Effect.fn("AnalyticsService.operational")(function* (
        workspaceId: string
      ) {
        const versionKey = operationalStatsVersionKey(workspaceId);
        const cachedVersionRaw = yield* cache
          .get(versionKey)
          .pipe(Effect.orElseSucceed(() => null));
        if (cachedVersionRaw) {
          const cachedVersion = Schema.decodeUnknownOption(
            Schema.fromJsonString(Schema.Number)
          )(cachedVersionRaw);
          if (Option.isSome(cachedVersion)) {
            const cachedRaw = yield* cache
              .get(operationalStatsCacheKey(workspaceId, cachedVersion.value))
              .pipe(Effect.orElseSucceed(() => null));
            if (cachedRaw) {
              const cached = decodeJson(CachedStats, cachedRaw);
              if (
                cached &&
                cached.value.workspaceId === workspaceId &&
                cached.value.statsVersion === cachedVersion.value
              ) {
                return cached.value;
              }
            }
          }
        }
        const row = yield* findStats(workspaceId).pipe(Effect.orDie);
        if (Option.isNone(row)) {
          return yield* new NotFoundError({
            message: "Workspace not found",
            resource: "workspace",
          });
        }
        const now = yield* DateTime.now;
        const value: WorkspaceOperationalStats = {
          workspaceId,
          statsVersion: row.value.statsVersion,
          counts: {
            totalPosts: row.value.totalPosts,
            drafts: row.value.drafts,
            pendingReview: row.value.pendingReview,
            scheduled: row.value.scheduled,
            publishing: row.value.publishing,
            published: row.value.published,
            partiallyFailed: row.value.partiallyFailed,
            failed: row.value.failed,
            scheduledNextSevenDays: row.value.scheduledNextSevenDays,
            publishedLastThirtyDays: row.value.publishedLastThirtyDays,
          },
          streak: calculatePublishingStreak(
            row.value.publishedDates.map((date) => DateTime.makeUnsafe(date)),
            now
          ),
          generatedAt: DateTime.formatIso(now),
        };
        yield* cache
          .put(
            operationalStatsCacheKey(workspaceId, row.value.statsVersion),
            JSON.stringify({ value }),
            EDGE_STATS_TTL_SECONDS
          )
          .pipe(Effect.ignore);
        yield* cache
          .put(
            versionKey,
            JSON.stringify(row.value.statsVersion),
            EDGE_STATS_TTL_SECONDS
          )
          .pipe(Effect.ignore);
        return value;
      });

      const loadPeriod = Effect.fn("AnalyticsService.loadPeriod")(function* (
        request: InsightPeriodRequest
      ) {
        const key =
          insightPeriodCacheKey(request) +
          (yield* deliveryCacheSuffix(request.deliveries));
        const cachedRaw = yield* cache
          .get(key)
          .pipe(Effect.orElseSucceed(() => null));
        const entry = cachedRaw
          ? decodeJson(CachedInsightPeriod, cachedRaw)
          : null;
        const cached =
          entry?.key === key &&
          matchesPeriod(entry.value, request) &&
          (!entry.media || validRanking(entry.media))
            ? entry
            : null;
        const now = yield* DateTime.now;
        if (
          cached &&
          withinInsightAge(cached.cachedAt, now, INSIGHTS_FRESH_SECONDS)
        ) {
          return { ...cached, stale: false, write: undefined };
        }

        const fetched = yield* provider
          .fetchPeriod(request)
          .pipe(Effect.result);
        if (fetched._tag === "Success") {
          if (
            "period" in fetched.success &&
            !validRanking(fetched.success.media)
          ) {
            return yield* invalidRanking();
          }
          const next: typeof CachedInsightPeriod.Type = {
            key,
            ...("period" in fetched.success
              ? {
                  value: fetched.success.period,
                  media: rankMedia(fetched.success.media),
                }
              : { value: fetched.success }),
            cachedAt: DateTime.formatIso(now),
          };
          if (!matchesPeriod(next.value, request)) {
            return yield* new AnalyticsProviderError({
              message:
                "The provider returned an invalid reporting period or count.",
              retryable: false,
            });
          }
          return {
            ...next,
            stale: false,
            write: cache
              .put(key, JSON.stringify(next), INSIGHTS_STALE_RETENTION_SECONDS)
              .pipe(Effect.ignore),
          };
        }
        if (
          cached &&
          fetched.failure.retryable &&
          withinInsightAge(
            cached.cachedAt,
            yield* DateTime.now,
            INSIGHTS_STALE_RETENTION_SECONDS
          )
        ) {
          return { ...cached, stale: true, write: undefined };
        }
        return yield* fetched.failure;
      });

      const loadRecentMedia = Effect.fn("AnalyticsService.loadRecentMedia")(
        function* (request: InsightPeriodRequest & { platform: string }) {
          const key =
            recentMediaCacheKey(request) +
            (yield* deliveryCacheSuffix(request.deliveries));
          const cachedRaw = yield* cache
            .get(key)
            .pipe(Effect.orElseSucceed(() => null));
          const entry = cachedRaw
            ? decodeJson(CachedRecentMedia, cachedRaw)
            : null;
          const cached =
            entry?.key === key && validRanking(entry.value) ? entry : null;
          const now = yield* DateTime.now;
          if (
            cached &&
            withinInsightAge(cached.cachedAt, now, INSIGHTS_FRESH_SECONDS)
          ) {
            return { ...cached, stale: false, write: undefined };
          }
          const fetched = yield* provider
            .fetchRecentMedia({ ...request, limit: 50 })
            .pipe(Effect.result);
          if (fetched._tag === "Success") {
            if (!validRanking(fetched.success)) {
              return yield* invalidRanking();
            }
            const next = {
              key,
              value: rankMedia(fetched.success),
              cachedAt: DateTime.formatIso(now),
            };
            return {
              ...next,
              stale: false,
              write: cache
                .put(
                  key,
                  JSON.stringify(next),
                  INSIGHTS_STALE_RETENTION_SECONDS
                )
                .pipe(Effect.ignore),
            };
          }
          if (
            cached &&
            fetched.failure.retryable &&
            withinInsightAge(
              cached.cachedAt,
              yield* DateTime.now,
              INSIGHTS_STALE_RETENTION_SECONDS
            )
          ) {
            return { ...cached, stale: true, write: undefined };
          }
          return yield* fetched.failure;
        }
      );

      const insights = Effect.fn("AnalyticsService.insights")(
        function* (input: {
          readonly workspaceId: string;
          readonly connectionId: string;
          readonly windowDays: number;
        }) {
          // A disconnect, transfer or credential change invalidates all cached provider data.
          const currentRevision = sql<{
            revision: string;
            platform: string;
            profileId: string;
            targetType: string | null;
            manager: string | null;
            canRefresh: boolean;
            needsRefresh: boolean;
          }>`SELECT xmin::text AS revision, platform, profile_id,
            metadata->>'linkedinTargetType' AS target_type,
            metadata->>'googleBusinessAccount' AS manager,
            ${insightRefreshGrant(sql)} AS can_refresh,
            expires_at <= now() + interval '2 minutes' AS needs_refresh
            FROM connections
            WHERE id=${input.connectionId} AND workspace_id=${input.workspaceId}
            AND disconnected_at IS NULL AND (expires_at IS NULL OR expires_at>now() OR platform IN ${sql.in(Object.keys(reconnectMessages))})`.pipe(
            Effect.orDie
          );
          const selected = (yield* currentRevision)[0];
          let connection = selected;
          const platform = selected?.platform;
          if (platform === "TWITTER" && !provider.xAnalyticsEnabled) {
            return yield* new AnalyticsProviderError({
              message: "X reporting is disabled for this deployment.",
              retryable: false,
            });
          }
          if (connection?.canRefresh && connection.needsRefresh) {
            yield* provider.refreshGrant(
              input.workspaceId,
              input.connectionId,
              connection.revision
            );
            connection = (yield* currentRevision)[0];
          }
          // A concurrent renewal can replace the token, but must not switch the report's subject.
          if (
            !(selected && connection) ||
            connection.platform !== platform ||
            connection.profileId !== selected.profileId ||
            connection.targetType !== selected.targetType ||
            connection.manager !== selected.manager
          ) {
            return yield* new NotFoundError({
              message: "Connection not found",
              resource: "connection",
            });
          }
          const reconnect = reconnectMessages[connection.platform];
          if (
            reconnect &&
            (connection.needsRefresh ||
              ((platform === "YOUTUBE" || platform === "TIKTOK") &&
                !connection.canRefresh))
          ) {
            return yield* new AnalyticsProviderError({
              message: reconnect,
              retryable: false,
            });
          }
          const report = reports[connection.platform];
          if (!report) {
            return yield* new AnalyticsProviderError({
              message: "Reporting is unavailable for this platform",
              retryable: false,
            });
          }
          const revision = connection.revision;
          const now = yield* DateTime.now;
          const { since, until, previousSince } = reportingRange(
            DateTime.toDateUtc(now),
            input.windowDays,
            report.timeZone === "America/Los_Angeles"
          );
          // LinkedIn ranks the latest five deliveries across all dates. Bluesky
          // and Farcaster use the 26th delivery to mark a truncated reporting day.
          const linkedIn = platform === "LINKEDIN";
          const byPeriod = platform === "BLUESKY" || platform === "FARCASTER";
          const receiptsForConnection = sql`
              SELECT t.platform_post_id AS id, min(t.posted_at) AS sent,
                     min(t.post_id) AS post_id, min(t.id) AS target_id
              FROM post_targets t JOIN posts p ON p.id=t.post_id
              WHERE p.workspace_id=${input.workspaceId} AND p.deleted_at IS NULL
                AND t.connection_id=${input.connectionId} AND t.superseded_at IS NULL
                AND t.status='published' AND t.platform_post_id IS NOT NULL`;
          const ranked = linkedIn
            ? sql`
              SELECT * FROM receipts WHERE sent IS NOT NULL ORDER BY sent DESC,id LIMIT 5`
            : sql`
              SELECT * FROM (
                SELECT *,row_number() OVER (PARTITION BY sent >= ${since}::timestamp AT TIME ZONE 'UTC' ORDER BY sent DESC,id) AS position
                FROM receipts WHERE sent >= ${previousSince}::timestamp AT TIME ZONE 'UTC' AND sent < ${until}::timestamp AT TIME ZONE 'UTC'
              ) periods WHERE position<=26`;
          const readDeliveries = () =>
            sql<{
              id: string;
              publishedAt: string;
              postId: string;
              targetId: string;
            }>`
            WITH receipts AS (
              ${receiptsForConnection}
              ${linkedIn ? sql`AND t.platform_post_id ~ '^urn:li:(share|ugcPost):[0-9]{1,20}$'` : sql``}
              GROUP BY t.platform_post_id HAVING count(*)=1
            )
            SELECT id,post_id,target_id,to_char(sent AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS published_at
            FROM (${ranked}) selected ORDER BY sent DESC,id`.pipe(Effect.orDie);
          const snapshot =
            linkedIn || byPeriod ? yield* readDeliveries() : undefined;
          // Only remote IDs and publication times belong in provider requests and cache keys.
          const deliveries = snapshot?.map(({ id, publishedAt }) => ({
            id,
            publishedAt,
          }));
          const periodDeliveries = byPeriod ? deliveries : undefined;
          // Pin both requests and their cache entries to the same UTC cutoff,
          // even when a slow provider read spans midnight.
          const historyStart =
            platform === "PINTEREST" || platform === "INSTAGRAM"
              ? accountHistoryStart(now)
              : null;
          const current = yield* loadPeriod({
            ...input,
            historyStart,
            deliveries: periodDeliveries?.filter((d) => d.publishedAt >= since),
            revision,
            since,
            until,
          });
          const previous = yield* loadPeriod({
            ...input,
            historyStart,
            deliveries: periodDeliveries?.filter((d) => d.publishedAt < since),
            revision,
            since: previousSince,
            until: since,
          });
          // Some providers return the complete report in one call, including an empty ranking when unsupported.
          const recentMedia = current.media
            ? {
                value: current.media,
                cachedAt: current.cachedAt,
                stale: current.stale,
                write: undefined,
              }
            : yield* loadRecentMedia({
                platform: connection.platform,
                ...input,
                deliveries: linkedIn ? deliveries : undefined,
                revision,
                since,
                until,
              });
          // Recheck the whole selection, including new deliveries that displaced
          // a ranked post, before preparing a completion or warming any cache.
          const mediaIds = recentMedia.value.map((item) => item.id);
          const receipts = snapshot
            ? yield* readDeliveries()
            : mediaIds.length
              ? yield* sql<{ id: string; postId: string; targetId: string }>`
              ${receiptsForConnection} AND t.platform_post_id IN ${sql.in(mediaIds)}
              GROUP BY t.platform_post_id HAVING count(*)=1`.pipe(Effect.orDie)
              : [];
          if (
            snapshot &&
            JSON.stringify(snapshot) !== JSON.stringify(receipts)
          ) {
            return yield* new AnalyticsProviderError({
              message:
                "Workspace deliveries changed during reporting. Reload the report.",
              retryable: true,
            });
          }
          const byMedia = new Map(
            receipts.map(({ id, postId, targetId }) => [
              id,
              { postId, targetId },
            ])
          );
          if ((yield* currentRevision)[0]?.revision !== revision) {
            return yield* new NotFoundError({
              message: "Connection changed while loading insights",
              resource: "connection",
            });
          }
          const stale = current.stale || previous.stale || recentMedia.stale;
          const writes = [current.write, previous.write, recentMedia.write];
          // Prepare before warming the cache so a failed enqueue can be retried.
          if (
            !stale &&
            writes.some(Boolean) &&
            (yield* WorkspaceWebhookConfig).analyticsWorkspaceIds?.has(
              input.workspaceId
            )
          ) {
            const completed = yield* DateTime.now;
            yield* jobs.enqueue({
              workspaceId: input.workspaceId,
              payload: {
                _tag: "DeliverAnalyticsCompletion",
                connectionId: input.connectionId,
                revision,
                windowDays: input.windowDays,
                since,
                until,
                occurredAt: DateTime.formatIso(completed),
              },
              runAt: DateTime.toDateUtc(completed),
              idempotencyKey: `analytics-completed:${input.workspaceId}:${crypto.randomUUID()}`,
              maxAttempts: 12,
            });
          }
          for (const write of writes) {
            if (write) {
              yield* write;
            }
          }
          return {
            reporting: {
              workspaceId: input.workspaceId,
              connectionId: input.connectionId,
              windowDays: input.windowDays,
              platform: connection.platform,
              ...report,
              interval: "day" as const,
              unit: "count" as const,
              endExclusive: true as const,
              maxWindowDays: 90,
              historyStart,
              freshSeconds: INSIGHTS_FRESH_SECONDS,
            },
            current: current.value,
            previous: previous.value,
            percentageChange: compareInsightTotals(
              current.value.totals,
              previous.value.totals
            ),
            topPosts: recentMedia.value
              .filter((item) => !snapshot || byMedia.has(item.id))
              .map((item) => ({
                ...item,
                receipt: byMedia.get(item.id) ?? null,
              })),
            stale,
            cachedAt: [
              current.cachedAt,
              previous.cachedAt,
              recentMedia.cachedAt,
            ].sort()[0]!,
          };
        }
      );

      const invalidate = Effect.fn("AnalyticsService.invalidate")(function* (
        workspaceId: string
      ) {
        const rows = yield* sql<{ statsVersion: string }>`
            UPDATE workspaces SET stats_version = stats_version + 1
            WHERE id = ${workspaceId} RETURNING stats_version::text AS stats_version`.pipe(
          Effect.orDie
        );
        const version = Number(rows[0]?.statsVersion ?? 0);
        yield* cache
          .put(
            operationalStatsVersionKey(workspaceId),
            JSON.stringify(version),
            EDGE_STATS_TTL_SECONDS
          )
          .pipe(Effect.ignore);
        return version;
      });

      return AnalyticsService.of({ operational, insights, invalidate });
    })
  );
}
