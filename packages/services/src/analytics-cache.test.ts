import { Effect } from "effect";
import { describe, expect, it, vi } from "vitest";
import {
  AnalyticsCache,
  insightPeriodCacheKey,
  makeMemoryAnalyticsCacheLayer,
  operationalStatsCacheKey,
  recentMediaCacheKey,
} from "./analytics-cache";

describe("AnalyticsCache", () => {
  it("keys operational responses by workspace stats version", () => {
    expect(operationalStatsCacheKey("workspace_one", 7)).toBe(
      "analytics:operational:workspace_one:v7"
    );
  });

  it("separates verified Meta and YouTube rankings from older cached samples", () => {
    const input = {
      workspaceId: "w",
      connectionId: "c",
      revision: "1",
      since: "2026-01-01",
      until: "2026-01-08",
    };
    const old = "analytics:insights:v4:w:c:1:recent-media:lifetime";
    for (const platform of ["INSTAGRAM", "THREADS", "FACEBOOK"]) {
      expect(recentMediaCacheKey({ ...input, platform })).not.toBe(old);
    }
    expect(recentMediaCacheKey({ ...input, platform: "LINKEDIN" })).toBe(old);
    expect(recentMediaCacheKey({ ...input, platform: "YOUTUBE" })).not.toBe(
      "analytics:insights:v4:w:c:1:recent-media:2026-01-01:2026-01-08"
    );
  });

  it("isolates clipped reports from empty historical samples without invalidating complete periods", () => {
    const query = {
      workspaceId: "w",
      connectionId: "c",
      revision: "1",
      since: "2026-01-01",
      until: "2026-02-01",
    };
    const key = insightPeriodCacheKey(query);
    expect(
      insightPeriodCacheKey({ ...query, historyStart: "2026-01-01" })
    ).toEqual(key);
    expect(
      insightPeriodCacheKey({ ...query, historyStart: "2026-01-15" })
    ).not.toEqual(key);
    expect(
      insightPeriodCacheKey({ ...query, historyStart: "2026-01-16" })
    ).not.toEqual(
      insightPeriodCacheKey({ ...query, historyStart: "2026-01-15" })
    );
  });
  it("expires fallback values at their own deadlines and respects replacement", async () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(1000);
    try {
      await Effect.runPromise(
        Effect.gen(function* () {
          const cache = yield* AnalyticsCache;
          yield* cache.put("stats", "old", 30);
          yield* cache.put("report", "first", 60);
          now.mockReturnValue(30_999);
          expect(yield* cache.get("stats")).toBe("old");
          yield* cache.put("report", "corrected", 60);
          now.mockReturnValue(31_000);
          expect(yield* cache.get("stats")).toBeNull();
          now.mockReturnValue(61_000);
          expect(yield* cache.get("report")).toBe("corrected");
          now.mockReturnValue(90_999);
          expect(yield* cache.get("report")).toBeNull();
        }).pipe(Effect.provide(makeMemoryAnalyticsCacheLayer()))
      );
    } finally {
      now.mockRestore();
    }
  });

  it("evicts old versions before dropping a recently corrected report", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const cache = yield* AnalyticsCache;
        for (let i = 0; i < 256; i++) {
          yield* cache.put(String(i), "sample", 60);
        }
        yield* cache.put("0", "corrected", 60);
        yield* cache.put("new", "latest", 60);
        expect(yield* cache.get("0")).toBe("corrected");
        expect(yield* cache.get("1")).toBeNull();
        expect(yield* cache.get("new")).toBe("latest");
      }).pipe(Effect.provide(makeMemoryAnalyticsCacheLayer()))
    );
  });

  it("round-trips values through an injectable adapter", async () => {
    const program = Effect.gen(function* () {
      const cache = yield* AnalyticsCache;
      yield* cache.put("key", "value", 30);
      return yield* cache.get("key");
    });
    await expect(
      Effect.runPromise(
        program.pipe(Effect.provide(makeMemoryAnalyticsCacheLayer()))
      )
    ).resolves.toBe("value");
  });
});
