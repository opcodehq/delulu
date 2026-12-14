import { AnalyticsCacheError } from "@delulu/core/domain/analytics";
import { Context, Effect, Layer } from "effect";

export interface KeyValueCacheBinding {
  readonly get: (key: string) => Promise<string | null>;
  readonly put: (
    key: string,
    value: string,
    options?: { readonly expirationTtl?: number }
  ) => Promise<void>;
  readonly delete?: (key: string) => Promise<void>;
}

/** Injectable edge/KV cache shared by short-lived stats and insights caches. */
export class AnalyticsCache extends Context.Service<
  AnalyticsCache,
  {
    readonly get: (
      key: string
    ) => Effect.Effect<string | null, AnalyticsCacheError>;
    readonly put: (
      key: string,
      value: string,
      ttlSeconds: number
    ) => Effect.Effect<void, AnalyticsCacheError>;
    readonly remove: (key: string) => Effect.Effect<void, AnalyticsCacheError>;
  }
>()("@delulu/services/AnalyticsCache") {}

export const makeAnalyticsCacheLayer = (binding: KeyValueCacheBinding) =>
  Layer.succeed(
    AnalyticsCache,
    AnalyticsCache.of({
      get: Effect.fn("AnalyticsCache.get")(function* (key: string) {
        return yield* Effect.tryPromise({
          try: () => binding.get(key),
          catch: (cause) =>
            new AnalyticsCacheError({
              message: `Unable to read analytics cache: ${String(cause)}`,
              retryable: true,
            }),
        });
      }),
      put: Effect.fn("AnalyticsCache.put")(function* (
        key: string,
        value: string,
        ttlSeconds: number
      ) {
        yield* Effect.tryPromise({
          try: () => binding.put(key, value, { expirationTtl: ttlSeconds }),
          catch: (cause) =>
            new AnalyticsCacheError({
              message: `Unable to write analytics cache: ${String(cause)}`,
              retryable: true,
            }),
        });
      }),
      remove: Effect.fn("AnalyticsCache.remove")(function* (key: string) {
        if (binding.delete) {
          yield* Effect.tryPromise({
            try: () => binding.delete!(key),
            catch: (cause) =>
              new AnalyticsCacheError({
                message: `Unable to remove analytics cache: ${String(cause)}`,
                retryable: true,
              }),
          });
        }
      }),
    })
  );

export const makeMemoryAnalyticsCacheLayer = () => {
  // Bound the fallback even when versioned keys are never read again.
  const values = new Map<string, { value: string; expiresAt: number }>();
  const capacity = 256;
  return makeAnalyticsCacheLayer({
    get: async (key) => {
      const entry = values.get(key);
      if (!entry) {
        return null;
      }
      if (Date.now() >= entry.expiresAt) {
        values.delete(key);
        return null;
      }
      return entry.value;
    },
    put: async (key, value, options) => {
      values.delete(key);
      if (values.size >= capacity) {
        const oldest = values.keys().next();
        if (!oldest.done) {
          values.delete(oldest.value);
        }
      }
      values.set(key, {
        value,
        expiresAt: Date.now() + (options?.expirationTtl ?? 0) * 1000,
      });
    },
    delete: async (key) => {
      values.delete(key);
    },
  });
};

export const operationalStatsCacheKey = (
  workspaceId: string,
  statsVersion: number
): string => `analytics:operational:${workspaceId}:v${statsVersion}`;

export const operationalStatsVersionKey = (workspaceId: string): string =>
  `analytics:operational:${workspaceId}:current-version`;

export const insightPeriodCacheKey = (input: {
  readonly historyStart?: string | null;
  readonly workspaceId: string;
  readonly connectionId: string;
  readonly revision: string;
  readonly since: string;
  readonly until: string;
}): string => {
  const key = `analytics:insights:v4:${input.workspaceId}:${input.connectionId}:${input.revision}:${input.since}:${input.until}`;
  return input.historyStart && input.since < input.historyStart
    ? `${key}:retained:${input.historyStart}`
    : key;
};

export const recentMediaCacheKey = (input: {
  readonly platform: string;
  readonly since: string;
  readonly until: string;
  readonly workspaceId: string;
  readonly connectionId: string;
  readonly revision: string;
}): string => {
  // v4 allowed partial Meta pages and ambiguous YouTube metadata.
  const version =
    input.platform === "INSTAGRAM" ||
    input.platform === "THREADS" ||
    input.platform === "FACEBOOK" ||
    input.platform === "YOUTUBE"
      ? "v5"
      : "v4";
  const period =
    input.platform === "YOUTUBE" || input.platform === "PINTEREST"
      ? `${input.since}:${input.until}`
      : "lifetime";
  return `analytics:insights:${version}:${input.workspaceId}:${input.connectionId}:${input.revision}:recent-media:${period}`;
};
