import { makeTokenCipher, TokenCipher } from "@delulu/core";
import { makePostgresTypes } from "@delulu/db/postgres-types";
import {
  AnalyticsService,
  IdentityService,
  makeAnalyticsCacheLayer,
} from "@delulu/services";
import { PgClient } from "@effect/sql-pg";
import { Effect, String as EffectString, Layer, Redacted } from "effect";
import { SqlClient } from "effect/sql";
import { afterEach, expect, it, vi } from "vitest";
import { LiveInsightsProviderLive } from "../src/live-insights";

const cipher = makeTokenCipher("synthetic insights test");
const pg = PgClient.layer({
  url: Redacted.make(
    process.env.DATABASE_URL ?? "postgres://delulu:delulu@localhost:5432/delulu"
  ),
  types: makePostgresTypes(),
  transformResultNames: EffectString.snakeToCamel,
  transformQueryNames: EffectString.camelToSnake,
  transformJson: true,
});
const cache = new Map<string, string>();
const expireReports = () => {
  for (const [key, value] of cache) {
    cache.set(
      key,
      JSON.stringify({
        ...JSON.parse(value),
        cachedAt: new Date(Date.now() - 7_200_000).toISOString(),
      })
    );
  }
};
const layer = Layer.merge(
  IdentityService.layer,
  AnalyticsService.layer.pipe(
    Layer.provide([
      makeAnalyticsCacheLayer({
        get: async (key) => cache.get(key) ?? null,
        put: async (key, value) => {
          cache.set(key, value);
        },
      }),
      LiveInsightsProviderLive.pipe(
        Layer.provide(Layer.succeed(TokenCipher, cipher))
      ),
    ])
  )
).pipe(Layer.provideMerge(pg));
afterEach(() => vi.unstubAllGlobals());

it("refreshes one expired YouTube grant under contention and isolates reports by range, owner and revision", async () => {
  const requests: string[] = [];
  let views = 10;
  let httpStatus = 200;
  const channel = crypto.randomUUID();
  const request = vi.fn(async (input: string | URL, init: RequestInit) => {
    const url = new URL(input);
    requests.push(url.pathname);
    if (url.href === "https://oauth2.googleapis.com/token") {
      expect(String(init.body)).toContain("refresh_token=refresh-test");
      return Response.json({ access_token: "rotated", expires_in: 3600 });
    }
    expect(new Headers(init.headers).get("authorization")).toBe(
      "Bearer rotated"
    );
    if (url.origin === "https://www.googleapis.com") {
      return Response.json({
        items: [
          {
            id: "reported",
            snippet: {
              channelId: channel,
              title: "Report",
              publishedAt: "2026-03-06T00:00:00Z",
            },
          },
        ],
      });
    }
    if (url.origin !== "https://youtubeanalytics.googleapis.com") {
      throw new Error("unexpected origin");
    }
    expect(url.searchParams.get("ids")).toBe("channel==" + channel);
    if (httpStatus !== 200) {
      return new Response(null, { status: httpStatus });
    }
    const dimension = url.searchParams.get("dimensions");
    const end = url.searchParams.get("endDate");
    return Response.json({
      columnHeaders: [
        dimension,
        ...url.searchParams.get("metrics")!.split(","),
      ].map((name) => ({ name })),
      rows:
        dimension === "day"
          ? [[end, views, 1, 2, 3, 0]]
          : [["reported", 17, 2, 0, 1]],
    });
  });
  vi.stubGlobal("fetch", request);
  await Effect.runPromise(
    Effect.gen(function* () {
      const identity = yield* IdentityService;
      const owner = yield* identity.resolve({ sub: crypto.randomUUID() });
      const workspaceId = owner.personalWorkspace!.id;
      const analytics = yield* AnalyticsService;
      const sql = yield* SqlClient.SqlClient;
      const connectionId = crypto.randomUUID();
      const access = yield* cipher.encrypt("expired");
      const refresh = yield* cipher.encrypt("refresh-test");
      yield* sql`INSERT INTO connections(id,workspace_id,profile_id,platform,access_token,refresh_token,expires_at,metadata)
    VALUES(${connectionId},${workspaceId},${channel},'YOUTUBE',${access.ciphertext},${refresh.ciphertext},now()-interval '1 hour','{"youtubeAnalytics":true}')`;
      const load = (windowDays = 1, ws: string = workspaceId) =>
        analytics.insights({ workspaceId: ws, connectionId, windowDays });
      expect(yield* Effect.result(load(1, "another-workspace"))).toMatchObject({
        _tag: "Failure",
      });
      expect(requests).toHaveLength(0);
      const [result] = yield* Effect.all([load(), load()], { concurrency: 2 });
      expect(requests.filter((path) => path === "/token")).toHaveLength(1);
      expect(result.reporting).toMatchObject({
        platform: "YOUTUBE",
        timeZone: "America/Los_Angeles",
      });
      expect(result.current.totals).toMatchObject({
        impressions: 10,
        engagements: 6,
        followersGained: 0,
      });
      expect(result.topPosts).toMatchObject([
        { id: "reported", engagements: 3 },
      ]);
      const reads = requests.length;
      yield* load();
      expect(requests).toHaveLength(reads);
      yield* load(7);
      expect(requests).toHaveLength(reads + 4);
      expireReports();
      views = 15;
      expect((yield* load()).current.totals.impressions).toBe(15);
      expireReports();
      httpStatus = 429;
      expect(yield* load()).toMatchObject({
        stale: true,
        current: { totals: { impressions: 15 } },
      });
      httpStatus = 403;
      expect(yield* Effect.result(load())).toMatchObject({
        failure: { retryable: false },
      });
      const beforeRevocation = requests.length;
      yield* sql`UPDATE connections SET metadata='{"youtubeAnalytics":false}' WHERE id=${connectionId}`;
      expect(yield* Effect.result(load())).toMatchObject({
        failure: { retryable: false },
      });
      expect(requests).toHaveLength(beforeRevocation);
    }).pipe(Effect.provide(layer))
  );
});

it("keeps Threads period interactions separate from profile views and fails closed on revocation", async () => {
  const profile = String(Date.now());
  const request = vi.fn(async (input: URL, init: RequestInit) => {
    expect(new Headers(init.headers).get("authorization")).toBe(
      "Bearer threads-test"
    );
    expect(input.origin).toBe("https://graph.threads.net");
    if (input.pathname === `/v1.0/${profile}/threads`) {
      return Response.json({ data: [] });
    }
    expect(input.pathname).toBe(`/v1.0/${profile}/threads_insights`);
    const end = Number(input.searchParams.get("until")) * 1000;
    return Response.json({
      data: [
        {
          name: "views",
          period: "day",
          values: [{ value: 0, end_time: new Date(end).toISOString() }],
        },
        ...["likes", "replies", "reposts", "quotes"].map((name, i) => ({
          name,
          period: "day",
          total_value: { value: i },
        })),
      ],
    });
  });
  vi.stubGlobal("fetch", request);
  await Effect.runPromise(
    Effect.gen(function* () {
      const owner = yield* (yield* IdentityService).resolve({
        sub: crypto.randomUUID(),
      });
      const workspaceId = owner.personalWorkspace!.id;
      const analytics = yield* AnalyticsService;
      const sql = yield* SqlClient.SqlClient;
      const connectionId = crypto.randomUUID();
      const access = yield* cipher.encrypt("threads-test");
      yield* sql`INSERT INTO connections(id,workspace_id,profile_id,platform,access_token) VALUES(${connectionId},${workspaceId},${profile},'THREADS',${access.ciphertext})`;
      const load = () =>
        analytics.insights({ workspaceId, connectionId, windowDays: 1 });
      const result = yield* load();
      expect(result.reporting).toMatchObject({
        platform: "THREADS",
        timeZone: "America/Los_Angeles",
      });
      expect(result.current.totals).toMatchObject({
        impressions: null,
        profileViews: 0,
        engagements: 6,
        followersGained: null,
      });
      expect(result.current.points).toMatchObject([
        { profileViews: 0, engagements: null },
      ]);
      yield* load();
      expect(request).toHaveBeenCalledTimes(3);
      expireReports();
      request.mockResolvedValueOnce(new Response(null, { status: 403 }));
      expect(yield* Effect.result(load())).toMatchObject({
        failure: { retryable: false },
      });
      yield* sql`UPDATE connections SET disconnected_at=now() WHERE id=${connectionId}`;
      expect(yield* Effect.result(load())).toMatchObject({
        failure: { _tag: "NotFoundError" },
      });
      expect(request).toHaveBeenCalledTimes(4);
    }).pipe(Effect.provide(layer))
  );
});

it("renews Pinterest, excludes paid impressions, scopes Pin rankings to the report and avoids out-of-range comparisons", async () => {
  const profile = "test" + crypto.randomUUID();
  const request = vi.fn(async (input: string | URL, init: RequestInit) => {
    const url = new URL(input);
    expect(url.origin).toBe("https://api.pinterest.com");
    if (url.pathname === "/v5/oauth/token") {
      expect(String(init.body)).toContain("refresh_token=pin-refresh");
      return Response.json({ access_token: "pin-new", expires_in: 3600 });
    }
    expect(new Headers(init.headers).get("Authorization")).toBe(
      "Bearer pin-new"
    );
    if (url.pathname === "/v5/user_account") {
      return Response.json({ username: profile });
    }
    if (url.pathname === "/v5/pins/456") {
      return Response.json({
        id: "456",
        title: "Design",
        is_owner: true,
        created_at: "2026-04-01T00:00:00Z",
      });
    }
    expect(url.searchParams.get("content_type")).toBe("ORGANIC");
    expect(url.searchParams.get("source")).toBe("YOUR_PINS");
    expect(url.searchParams.has("ad_account_id")).toBe(false);
    const metrics = { IMPRESSION: 12, ENGAGEMENT: 0 };
    if (url.pathname === "/v5/user_account/analytics/top_pins") {
      return Response.json({
        sort_by: "ENGAGEMENT",
        pins: [
          {
            pin_id: "456",
            metrics,
            data_status: { IMPRESSION: "READY", ENGAGEMENT: "READY" },
          },
        ],
      });
    }
    expect(url.pathname).toBe("/v5/user_account/analytics");
    return Response.json({
      all: {
        daily_metrics: [
          {
            date: url.searchParams.get("end_date"),
            metrics,
            data_status: "READY",
          },
        ],
      },
    });
  });
  vi.stubGlobal("fetch", request);
  await Effect.runPromise(
    Effect.gen(function* () {
      const owner = yield* (yield* IdentityService).resolve({
        sub: crypto.randomUUID(),
      });
      const workspaceId = owner.personalWorkspace!.id;
      const analytics = yield* AnalyticsService;
      const sql = yield* SqlClient.SqlClient;
      const connectionId = crypto.randomUUID();
      const access = yield* cipher.encrypt("pin-old");
      const refresh = yield* cipher.encrypt("pin-refresh");
      yield* sql`INSERT INTO connections(id,workspace_id,profile_id,platform,access_token,refresh_token,expires_at) VALUES(${connectionId},${workspaceId},${profile},'PINTEREST',${access.ciphertext},${refresh.ciphertext},now()-interval '1 hour')`;
      const load = (windowDays = 1) =>
        analytics.insights({ workspaceId, connectionId, windowDays });
      const result = yield* load();
      expect(result.reporting).toMatchObject({
        platform: "PINTEREST",
        timeZone: "UTC",
      });
      expect(result.current.totals).toMatchObject({
        impressions: 12,
        engagements: 0,
        profileViews: null,
      });
      expect(result.topPosts).toMatchObject([
        { id: "456", impressions: 12, engagements: 0 },
      ]);
      const calls = request.mock.calls.length;
      yield* load();
      expect(request.mock.calls.length).toBe(calls);
      const long = yield* load(90);
      expect(long.current.totals.impressions).toBeNull();
      expect(long.previous.missing?.impressions).toBe("outside_history");
      const paths = request.mock.calls.map(([url]) => new URL(url).pathname);
      expect(paths.filter((p) => p.endsWith("/analytics"))).toHaveLength(3);
      expect(paths.filter((p) => p.endsWith("/top_pins"))).toHaveLength(2);
      expect(paths.filter((p) => p.endsWith("/token"))).toHaveLength(1);
    }).pipe(Effect.provide(layer))
  );
});
