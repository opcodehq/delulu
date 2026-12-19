import { makeTokenCipher, TokenCipher } from "@delulu/core";
import { makePostgresTypes } from "@delulu/db/postgres-types";
import {
  AnalyticsService,
  IdentityService,
  JobService,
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
      Layer.succeed(JobService, {
        enqueue: () => Effect.die("Unexpected analytics webhook"),
        cancel: () => Effect.void,
      }),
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
  let conflicting = false;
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
      const video = {
        id: "reported",
        snippet: {
          channelId: channel,
          title: "Report",
          publishedAt: "2026-03-06T00:00:00Z",
        },
      };
      return Response.json({
        items: conflicting
          ? [
              video,
              { ...video, snippet: { ...video.snippet, title: "Changed" } },
            ]
          : [video],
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
      conflicting = true;
      const beforeConflict = [...cache];
      expect(yield* Effect.result(load())).toMatchObject({
        failure: { retryable: false },
      });
      expect([...cache]).toEqual(beforeConflict);
      conflicting = false;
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
      expect(long.reporting.historyStart).toBe(long.current.since);
      expect(result.reporting.historyStart).toBe(long.reporting.historyStart);
      const paths = request.mock.calls.map(([url]) => new URL(url).pathname);
      expect(paths.filter((p) => p.endsWith("/analytics"))).toHaveLength(3);
      expect(paths.filter((p) => p.endsWith("/top_pins"))).toHaveLength(2);
      expect(paths.filter((p) => p.endsWith("/token"))).toHaveLength(1);
      const clipped = yield* load(60);
      expect(clipped.previous.points).toHaveLength(60);
      expect(clipped.previous.points.at(-1)).toMatchObject({
        impressions: 12,
        engagements: 0,
      });
      expect(clipped.previous.missing?.impressions).toBe("outside_history");
      expect(clipped.previous.totals.impressions).toBeNull();
      expect(clipped.percentageChange.impressions).toBeNull();
      const reads = request.mock.calls.length;
      expect(yield* load(60)).toEqual(clipped);
      expect(request).toHaveBeenCalledTimes(reads);
    }).pipe(Effect.provide(layer))
  );
});

it("joins Facebook Page posts to their exact publishing receipt without masking revoked access", async () => {
  const profile = String(Date.now());
  const post = profile + "_456";
  let refused = false;
  const request = vi.fn(async (url: URL, init: RequestInit) => {
    expect(url.origin).toBe("https://graph.facebook.com");
    expect(new Headers(init.headers).get("Authorization")).toBe(
      "Bearer page-token"
    );
    expect(url.searchParams.has("access_token")).toBe(false);
    if (url.pathname.endsWith("/published_posts")) {
      expect(url.pathname).toBe(`/v23.0/${profile}/published_posts`);
      if (!url.searchParams.has("after")) {
        return Response.json({
          data: [],
          paging: { next: "ignored", cursors: { after: "page-two" } },
        });
      }
      expect(url.searchParams.get("after")).toBe("page-two");
      if (refused) {
        return new Response(null, { status: 403 });
      }
      return Response.json({
        data: [
          {
            id: post,
            created_time: "2026-01-02T07:00:00+0000",
            message: "Launch",
            permalink_url: "https://www.facebook.com/" + profile + "/posts/456",
            insights: {
              data: [
                {
                  name: "post_media_view",
                  period: "lifetime",
                  values: [{ value: 18 }],
                },
                {
                  name: "post_reactions_by_type_total",
                  period: "lifetime",
                  values: [{ value: { like: 2, love: 3 } }],
                },
              ],
            },
          },
        ],
      });
    }
    expect(url.pathname).toBe(`/v23.0/${profile}/insights`);
    const end_time = new Date(
      Number(url.searchParams.get("until")) * 1000
    ).toISOString();
    return Response.json({
      data: [
        ["page_media_view", 0],
        ["page_post_engagements", 9],
        ["page_views_total", 3],
        ["page_total_media_view_unique", 4],
        ["page_daily_follows", 1],
      ].map(([name, value]) => ({
        name,
        period: "day",
        values: [{ end_time, value }],
      })),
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
      const access = yield* cipher.encrypt("page-token");
      yield* sql`INSERT INTO connections(id,workspace_id,profile_id,platform,access_token) VALUES(${connectionId},${workspaceId},${profile},'FACEBOOK',${access.ciphertext})`;
      const postId = crypto.randomUUID();
      const targetId = crypto.randomUUID();
      yield* sql`INSERT INTO posts (id,workspace_id,status,content,created_by_member_id,source)
  SELECT ${postId},${workspaceId},'published','{"groups":[{"id":"group","isDefault":true,"segments":[]}]}',id,'app'
  FROM workspace_members WHERE workspace_id=${workspaceId} AND user_id=${owner.user.id}`;
      yield* sql`INSERT INTO post_targets(id,post_id,connection_id,group_id,status,platform_post_id,posted_at)
 VALUES (${targetId},${postId},${connectionId},'group','published',${post},now())`;
      const load = () =>
        analytics.insights({ workspaceId, connectionId, windowDays: 1 });
      const result = yield* load();
      expect(result.reporting).toMatchObject({
        platform: "FACEBOOK",
        timeZone: "America/Los_Angeles",
      });
      expect(result.current.totals).toEqual({
        impressions: 0,
        engagements: 9,
        profileViews: 3,
        reach: 4,
        followersGained: 1,
      });
      expect(result.topPosts).toMatchObject([
        {
          id: post,
          impressions: 18,
          engagements: 5,
          receipt: { postId, targetId },
        },
      ]);
      yield* load();
      expect(request).toHaveBeenCalledTimes(4);
      expireReports();
      const before = [...cache.entries()];
      refused = true;
      expect(yield* Effect.result(load())).toMatchObject({
        failure: { retryable: false },
      });
      expect(request).toHaveBeenCalledTimes(8);
      expect([...cache.entries()]).toEqual(before);
      refused = false;
      request.mockResolvedValueOnce(new Response(null, { status: 403 }));
      expect(yield* Effect.result(load())).toMatchObject({
        failure: { retryable: false },
      });
    }).pipe(Effect.provide(layer))
  );
});

const intervalStart = /start:(\d+)/;
it.each([
  "organization",
  "member",
])("reports LinkedIn %s metrics for the selected destination and drops deleted receipts", async (kind) => {
  const profile =
    kind === "member"
      ? crypto.randomUUID()
      : "urn:li:organization:" + Date.now();
  const post = "urn:li:share:9812345";
  const request = vi.fn(async (url: URL, init: RequestInit) => {
    if (String(url) === "https://www.linkedin.com/oauth/v2/accessToken") {
      expect(String(init.body)).toContain("refresh_token=refresh-page");
      return Response.json({
        access_token: "page-token",
        refresh_token: "renewed",
        expires_in: 86_400,
      });
    }
    expect(url.origin).toBe("https://api.linkedin.com");
    expect(init.redirect).toBe("manual");
    const headers = new Headers(init.headers);
    expect(headers.get("authorization")).toBe("Bearer page-token");
    if (url.pathname === "/v2/userinfo") {
      return Response.json({ sub: profile });
    }
    expect(headers.get("linkedin-version")).toBe("202607");
    expect(headers.get("x-restli-protocol-version")).toBe("2.0.0");
    const params = url.searchParams;
    if (kind === "organization") {
      expect(url.pathname).toBe("/rest/organizationalEntityShareStatistics");
      expect(params.get("organizationalEntity")).toBe(profile);
      const interval = params.get("timeIntervals");
      const start = Number(interval?.match(intervalStart)?.[1]);
      if (!interval) {
        expect(params.get("shares")).toBe("List(" + post + ")");
      }
      return Response.json({
        elements: [
          {
            organizationalEntity: profile,
            ...(interval
              ? { timeRange: { start, end: start + 86_400_000 } }
              : { share: post }),
            totalShareStatistics: {
              impressionCount: 0,
              likeCount: 1,
              commentCount: 2,
              shareCount: 3,
            },
          },
        ],
      });
    }
    expect(url.pathname).toBe("/rest/memberCreatorPostAnalytics");
    const metric = params.get("queryType")!;
    const count = { IMPRESSION: 0, REACTION: 1, COMMENT: 2, RESHARE: 3 }[
      metric
    ];
    const range = params.get("dateRange");
    expect(params.get("aggregation")).toBe(range ? "DAILY" : "TOTAL");
    expect(params.get("q")).toBe(range ? "me" : "entity");
    if (!range) {
      expect(params.get("entity")).toBe("(share:" + post + ")");
    }
    const dates = Array.from(
      range?.matchAll(/day:(\d+),month:(\d+),year:(\d+)/g) ?? [],
      ([, day, month, year]) => ({
        day: Number(day),
        month: Number(month),
        year: Number(year),
      })
    );
    return Response.json({
      elements: [
        {
          count,
          metricType: metric,
          ...(range
            ? { dateRange: { start: dates[0], end: dates[1] } }
            : { targetEntity: { share: post } }),
        },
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
      const access = yield* cipher.encrypt("page-token");
      yield* sql`INSERT INTO connections(id,workspace_id,profile_id,platform,access_token,metadata) VALUES(${connectionId},${workspaceId},${profile},'LINKEDIN',${access.ciphertext},jsonb_build_object('linkedinTargetType',${kind}::text))`;
      if (kind === "organization") {
        const refresh = yield* cipher.encrypt("refresh-page");
        yield* sql`UPDATE connections SET refresh_token=${refresh.ciphertext},expires_at=now()-interval '1 hour' WHERE id=${connectionId}`;
      }
      const postId = crypto.randomUUID();
      const targetId = crypto.randomUUID();
      yield* sql`INSERT INTO posts (id,workspace_id,status,content,created_by_member_id,source)
  SELECT ${postId},${workspaceId},'published','{"groups":[{"id":"group","isDefault":true,"segments":[]}]}',id,'app'
  FROM workspace_members WHERE workspace_id=${workspaceId} AND user_id=${owner.user.id}`;
      yield* sql`INSERT INTO post_targets(id,post_id,connection_id,group_id,status,platform_post_id,posted_at)
 VALUES (${targetId},${postId},${connectionId},'group','published',${post},now())`;
      const load = () =>
        analytics.insights({ workspaceId, connectionId, windowDays: 1 });

      const report = yield* load();
      expect(report.reporting.platform).toBe("LINKEDIN");
      expect(report.current.totals).toMatchObject({
        impressions: 0,
        engagements: 6,
        reach: null,
      });
      expect(report.previous.totals.engagements).toBe(6);
      expect(report.topPosts).toMatchObject([
        { id: post, engagements: 6, receipt: { postId, targetId } },
      ]);
      if (kind === "organization") {
        expect(
          request.mock.calls.filter(([url]) =>
            String(url).endsWith("/accessToken")
          )
        ).toHaveLength(1);
      }
      const calls = request.mock.calls.length;
      yield* load();
      expect(request).toHaveBeenCalledTimes(calls);
      yield* sql`UPDATE posts SET deleted_at=now() WHERE id=${postId}`;
      expect((yield* load()).topPosts).toEqual([]);
      expireReports();
      request.mockResolvedValueOnce(new Response(null, { status: 403 }));
      expect(yield* Effect.result(load())).toMatchObject({
        failure: { retryable: false },
      });
    }).pipe(Effect.provide(layer))
  );
});

it("keeps X reporting opt-in, caches rankings with each period and refuses stale data on revocation", async () => {
  const id = String(Date.now());
  const profile = id + "1";
  let revokedOnContinuation = false;
  const request = vi.fn(async (url: URL, init: RequestInit) => {
    if (String(url) === "https://api.x.com/2/oauth2/token") {
      expect(String(init.body)).toContain("refresh_token=x-refresh");
      return Response.json({
        access_token: "x-token",
        refresh_token: "rotated-x-refresh",
        expires_in: 7200,
      });
    }
    expect(url.origin).toBe("https://api.x.com");
    expect(new Headers(init.headers).get("authorization")).toBe(
      "Bearer x-token"
    );
    expect(init.redirect).toBe("manual");
    if (url.pathname === "/2/users/me") {
      return Response.json({ data: { id: profile } });
    }
    if (url.pathname === "/2/users/" + profile + "/tweets") {
      expect(url.searchParams.get("exclude")).toBe("retweets");
      expect(url.searchParams.get("post.fields")).toBe(
        "author_id,created_at,text"
      );
      const cursor = url.searchParams.get("pagination_token");
      if (cursor === null) {
        return Response.json({
          meta: { result_count: 0, next_token: "second" },
        });
      }
      expect(cursor).toBe("second");
      if (revokedOnContinuation) {
        return new Response(null, { status: 403 });
      }
      return Response.json({
        data: [
          {
            id,
            author_id: profile,
            created_at: "2020-02-02T00:00:00Z",
            text: "Launch",
          },
        ],
      });
    }
    expect(url.pathname).toBe("/2/tweets/analytics");
    expect(url.searchParams.get("ids")).toBe(id);
    expect(url.searchParams.get("granularity")).toBe("daily");
    return Response.json({
      data: [
        {
          id,
          timestamped_metrics: [
            {
              timestamp: url.searchParams.get("start_time"),
              metrics: { impressions: 0, engagements: 8 },
            },
          ],
        },
      ],
    });
  });
  vi.stubGlobal("fetch", request);
  try {
    vi.stubEnv("X_ANALYTICS_ENABLED", "false");
    await Effect.runPromise(
      Effect.gen(function* () {
        const owner = yield* (yield* IdentityService).resolve({
          sub: crypto.randomUUID(),
        });
        const workspaceId = owner.personalWorkspace!.id;
        const analytics = yield* AnalyticsService;
        const sql = yield* SqlClient.SqlClient;
        const connectionId = crypto.randomUUID();
        const token = yield* cipher.encrypt("expired-x-token");
        const refresh = yield* cipher.encrypt("x-refresh");
        yield* sql`INSERT INTO connections(id,workspace_id,profile_id,platform,access_token,refresh_token,expires_at) VALUES(${connectionId},${workspaceId},${profile},'TWITTER',${token.ciphertext},${refresh.ciphertext},now()-interval '1 hour')`;
        const load = () =>
          analytics.insights({ workspaceId, connectionId, windowDays: 1 });
        expect(yield* Effect.result(load())).toMatchObject({
          failure: { retryable: false },
        });
        expect(request).not.toHaveBeenCalled();
        vi.stubEnv("X_ANALYTICS_ENABLED", "true");
        const report = yield* load();
        expect(report.reporting.platform).toBe("TWITTER");
        expect(report.current.totals).toMatchObject({
          impressions: 0,
          engagements: 8,
          reach: null,
        });
        expect(report.previous.totals.engagements).toBe(8);
        expect(report.topPosts).toMatchObject([
          {
            id,
            caption: "Launch",
            engagements: 8,
            permalink: "https://x.com/i/status/" + id,
          },
        ]);
        expect((yield* load()).topPosts).toEqual(report.topPosts);
        expect(request).toHaveBeenCalledTimes(9);
        expireReports();
        revokedOnContinuation = true;
        const staleCache = new Map(cache);
        expect(yield* Effect.result(load())).toMatchObject({
          failure: { retryable: false },
        });
        expect(request).toHaveBeenCalledTimes(12);
        expect(cache).toEqual(staleCache);
        revokedOnContinuation = false;
        expireReports();
        request.mockResolvedValueOnce(new Response(null, { status: 429 }));
        expect((yield* load()).stale).toBe(true);
        expireReports();
        request.mockResolvedValueOnce(new Response(null, { status: 403 }));
        expect(yield* Effect.result(load())).toMatchObject({
          failure: { retryable: false },
        });
      }).pipe(Effect.provide(layer))
    );
  } finally {
    vi.unstubAllEnvs();
  }
});

it("uses the selected Google location for daily performance without inventing post rankings", async () => {
  const location = "locations/" + Date.now();
  const request = vi.fn(async (url: URL, init: RequestInit) => {
    expect(url.origin).toBe(
      "https://businessprofileperformance.googleapis.com"
    );
    expect(url.pathname).toBe(
      "/v1/" + location + ":fetchMultiDailyMetricsTimeSeries"
    );
    expect(new Headers(init.headers).get("authorization")).toBe(
      "Bearer location-grant"
    );
    const params = url.searchParams;
    const metrics = params.getAll("dailyMetrics");
    expect(metrics).toHaveLength(7);
    const part = (field: string) => {
      const start = params.get("dailyRange.start_date." + field);
      expect(start).toBe(params.get("dailyRange.end_date." + field));
      return Number(start);
    };
    const date = { year: part("year"), month: part("month"), day: part("day") };
    return Response.json({
      multiDailyMetricTimeSeries: [
        {
          dailyMetricTimeSeries: metrics.map((dailyMetric) => ({
            dailyMetric,
            timeSeries: {
              datedValues: [
                {
                  date,
                  ...(dailyMetric === "CALL_CLICKS" ? {} : { value: "2" }),
                },
              ],
            },
          })),
        },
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
      const access = yield* cipher.encrypt("location-grant");
      yield* sql`INSERT INTO connections(id,workspace_id,profile_id,platform,access_token) VALUES(${connectionId},${workspaceId},${location},'GOOGLE_BUSINESS',${access.ciphertext})`;
      const load = () =>
        analytics.insights({ workspaceId, connectionId, windowDays: 1 });
      const report = yield* load();
      expect(report.current.totals).toMatchObject({
        impressions: 8,
        engagements: 4,
        reach: null,
      });
      expect(report.previous.totals.engagements).toBe(4);
      expect(report.topPosts).toEqual([]);
      expect(report.reporting.ranking).toContain("unavailable");
      yield* load();
      expect(request).toHaveBeenCalledTimes(2);
      yield* sql`UPDATE connections SET disconnected_at=now() WHERE id=${connectionId}`;
      expect(yield* Effect.result(load())).toMatchObject({
        failure: { _tag: "NotFoundError" },
      });
      expect(request).toHaveBeenCalledTimes(2);
    }).pipe(Effect.provide(layer))
  );
});

it("requires an actual TikTok video.list grant and caches video totals by publication date", async () => {
  const profile = crypto.randomUUID();
  const request = vi.fn(async (url: URL, init: RequestInit) => {
    expect(url.origin).toBe("https://open.tiktokapis.com");
    expect(init.redirect).toBe("manual");
    expect(new Headers(init.headers).get("authorization")).toBe(
      "Bearer creator"
    );
    if (url.pathname === "/v2/user/info/") {
      return Response.json({
        data: { user: { open_id: profile } },
        error: { code: "ok" },
      });
    }
    expect(url.pathname).toBe("/v2/video/list/");
    expect(init.method).toBe("POST");
    const body = JSON.parse(String(init.body));
    expect(body.max_count).toBe(20);
    return Response.json({
      data: {
        videos: [
          {
            id: "912345",
            title: "Creator update",
            share_url: "https://www.tiktok.com/@example/video/912345",
            create_time: body.cursor / 1000 - 100,
            view_count: 23,
            like_count: 0,
            comment_count: 1,
            share_count: 2,
          },
        ],
        has_more: false,
      },
      error: { code: "ok" },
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
      const access = yield* cipher.encrypt("creator");
      yield* sql`INSERT INTO connections(id,workspace_id,profile_id,platform,access_token) VALUES(${connectionId},${workspaceId},${profile},'TIKTOK',${access.ciphertext})`;
      const load = () =>
        analytics.insights({ workspaceId, connectionId, windowDays: 1 });
      expect(yield* Effect.result(load())).toMatchObject({
        failure: { retryable: false },
      });
      expect(request).not.toHaveBeenCalled();
      yield* sql`UPDATE connections SET metadata='{"tiktokAnalytics":true}' WHERE id=${connectionId}`;
      const result = yield* load();
      expect(result.current.totals).toMatchObject({
        impressions: 23,
        engagements: 3,
        reach: null,
      });
      expect(result.reporting.definitions.impressions).toContain("Lifetime");
      expect(result.topPosts).toMatchObject([
        { caption: "Creator update", impressions: 23, engagements: 3 },
      ]);
      expect((yield* load()).topPosts).toEqual(result.topPosts);
      expect(request).toHaveBeenCalledTimes(4);
      yield* sql`UPDATE connections SET metadata='{"tiktokAnalytics":false}' WHERE id=${connectionId}`;
      expect(yield* Effect.result(load())).toMatchObject({
        failure: { retryable: false },
      });
      expect(request).toHaveBeenCalledTimes(4);
    }).pipe(Effect.provide(layer))
  );
});

it("reports public Bluesky interactions only for current workspace receipts and invalidates deleted deliveries", async () => {
  const did = `did:web:${crypto.randomUUID()}.example.test`;
  const uri = `at://${did}/app.bsky.feed.post/first`;
  const request = vi.fn(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = new Request(input, init);
      const url = new URL(req.url);
      expect(url.origin + url.pathname).toBe(
        "https://public.api.bsky.app/xrpc/app.bsky.feed.getPosts"
      );
      expect(url.searchParams.getAll("uris")).toEqual([uri]);
      expect(req.headers.has("authorization")).toBe(false);
      return Response.json({
        posts: [
          {
            uri,
            author: { did },
            record: { $type: "app.bsky.feed.post", text: "Hello" },
            likeCount: 3,
            replyCount: 0,
            repostCount: 2,
            quoteCount: 1,
          },
        ],
      });
    }
  );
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
      yield* sql`INSERT INTO connections(id,workspace_id,profile_id,platform,access_token) VALUES(${connectionId},${workspaceId},${did},'BLUESKY','unused')`;
      const postId = crypto.randomUUID();
      const targetId = crypto.randomUUID();
      yield* sql`INSERT INTO posts (id,workspace_id,status,content,created_by_member_id,source)
    SELECT ${postId},${workspaceId},'published','{"groups":[{"id":"group","isDefault":true,"segments":[]}]}',id,'app'
    FROM workspace_members WHERE workspace_id=${workspaceId} AND user_id=${owner.user.id}`;
      yield* sql`INSERT INTO post_targets(id,post_id,connection_id,group_id,status,platform_post_id,posted_at)
    VALUES (${targetId},${postId},${connectionId},'group','published',${uri},now()-interval '1 day')`;
      const load = () =>
        analytics.insights({ workspaceId, connectionId, windowDays: 7 });
      const report = yield* load();
      expect(report.reporting.platform).toBe("BLUESKY");
      expect(report.current.totals).toMatchObject({
        engagements: 6,
        impressions: null,
        reach: null,
      });
      expect(report.previous.totals.engagements).toBeNull();
      expect(report.topPosts).toMatchObject([
        {
          id: uri,
          caption: "Hello",
          engagements: 6,
          receipt: { postId, targetId },
        },
      ]);
      yield* load();
      expect(request).toHaveBeenCalledTimes(1);
      expireReports();
      request.mockResolvedValueOnce(new Response(null, { status: 429 }));
      expect((yield* load()).stale).toBe(true);
      yield* sql`UPDATE posts SET deleted_at=now() WHERE id=${postId}`;
      const empty = yield* load();
      expect(empty.topPosts).toEqual([]);
      expect(empty.current.totals.engagements).toBeNull();
      expect(request).toHaveBeenCalledTimes(2);
    }).pipe(Effect.provide(layer))
  );
});

it("isolates Farcaster cast reports by signer and period, and refuses stale data on revoked access", async () => {
  const fid = Number(String(Date.now()).slice(-12));
  const signerUuid = crypto.randomUUID();
  const hashes = ["0x" + "a".repeat(40), "0x" + "b".repeat(40)];
  let approved = true;
  const lookups: string[] = [];
  const request = vi.fn(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = new Request(input, init);
      const url = new URL(req.url);
      expect(req.headers.get("x-api-key")).toBe("fixture-key");
      expect(req.headers.has("authorization")).toBe(false);
      expect(req.redirect).toBe("manual");
      expect(req.method).toBe("GET");
      expect(url.origin).toBe("https://api.neynar.com");
      if (url.pathname === "/v2/farcaster/signer/") {
        expect(url.searchParams.get("signer_uuid")).toBe(signerUuid);
        return Response.json({
          status: approved ? "approved" : "revoked",
          signer_uuid: signerUuid,
          fid,
        });
      }
      expect(url.pathname).toBe("/v2/farcaster/casts/");
      const hash = url.searchParams.get("casts")!;
      expect(hashes).toContain(hash);
      lookups.push(hash);
      return Response.json({
        result: {
          casts: [
            {
              hash,
              author: { fid },
              text: "A cast",
              reactions: {
                likes_count: hash === hashes[0] ? 4 : 1,
                recasts_count: 1,
              },
              replies: { count: 1 },
            },
          ],
        },
      });
    }
  );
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
      const access = yield* cipher.encrypt(
        JSON.stringify({ apiKey: "fixture-key", signerUuid })
      );
      yield* sql`INSERT INTO connections(id,workspace_id,profile_id,platform,access_token) VALUES(${connectionId},${workspaceId},${String(fid)},'FARCASTER',${access.ciphertext})`;
      const receipts = [];
      for (const [index, hash] of hashes.entries()) {
        const postId = crypto.randomUUID();
        const targetId = crypto.randomUUID();
        receipts.push({ postId, targetId });
        yield* sql`INSERT INTO posts (id,workspace_id,status,content,created_by_member_id,source)
      SELECT ${postId},${workspaceId},'published','{"groups":[{"id":"group","isDefault":true,"segments":[]}]}',id,'app'
      FROM workspace_members WHERE workspace_id=${workspaceId} AND user_id=${owner.user.id}`;
        yield* sql`INSERT INTO post_targets(id,post_id,connection_id,group_id,status,platform_post_id,posted_at)
      VALUES (${targetId},${postId},${connectionId},'group','published',${hash},now()-${1 + index * 7}*interval '1 day')`;
      }
      const load = () =>
        analytics.insights({ workspaceId, connectionId, windowDays: 7 });
      const report = yield* load();
      expect(report.reporting.platform).toBe("FARCASTER");
      expect(report.current.totals).toMatchObject({
        engagements: 6,
        impressions: null,
        reach: null,
      });
      expect(report.previous.totals.engagements).toBe(3);
      expect(report.percentageChange.engagements).toBe(100);
      expect(report.topPosts).toMatchObject([
        {
          id: hashes[0],
          caption: "A cast",
          engagements: 6,
          receipt: receipts[0],
        },
      ]);
      yield* load();
      expect(lookups).toEqual(hashes);
      yield* sql`UPDATE posts SET deleted_at=now() WHERE id=${receipts[0].postId}`;
      expect((yield* load()).topPosts).toEqual([]);
      expireReports();
      approved = false;
      expect(yield* Effect.result(load())).toMatchObject({
        failure: { retryable: false },
      });
      expect(lookups).toEqual(hashes);
    }).pipe(Effect.provide(layer))
  );
});
