import { Effect, Schema } from "effect";
import { afterEach, expect, it, vi } from "vitest";
import { fetchInsightsJson } from "./insights-http";
import { instagramPeriod, recentMetaMedia } from "./live-insights";
import { mediaTotals, reportingWindows, summarizePeriod } from "./meta-period";

const metrics = Schema.Struct({ count: Schema.Number });
const url = new URL("https://graph.instagram.com/v24.0/123/insights");
const token = "sensitive";
const load = (destination = url) =>
  fetchInsightsJson(metrics, destination, token).pipe(
    Effect.result,
    Effect.runPromise
  );
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("keeps credentials out of URLs and refuses other origins and redirects", async () => {
  const request = vi.fn().mockResolvedValueOnce(Response.json({ count: 0 }));
  vi.stubGlobal("fetch", request);
  expect(await load()).toMatchObject({ success: { count: 0 } });
  expect(String(request.mock.calls[0]?.[0])).not.toContain(token);
  expect(request.mock.calls[0]?.[1]).toMatchObject({
    headers: { Authorization: "Bearer " + token },
    redirect: "manual",
  });
  expect(await load(new URL("https://other.example"))).toMatchObject({
    failure: { retryable: false },
  });
  expect(request).toHaveBeenCalledTimes(1);
});

it("never returns upstream content or transport exceptions in analytics errors", async () => {
  const request = vi
    .fn()
    .mockResolvedValueOnce(new Response(token, { status: 403 }))
    .mockResolvedValueOnce(new Response(token, { status: 429 }))
    .mockResolvedValueOnce(new Response(token))
    .mockResolvedValueOnce(Response.json({ count: token }))
    .mockRejectedValueOnce(new Error(token));
  vi.stubGlobal("fetch", request);
  for (const retryable of [false, true, false, false, true]) {
    const result = await load();
    expect(result).toMatchObject({ _tag: "Failure", failure: { retryable } });
    if (result._tag === "Failure") {
      expect(result.failure.message).not.toContain(token);
    }
  }
});

it("allows cached fallback when the response stream fails after the headers", async () => {
  const body = new ReadableStream({
    start(controller) {
      controller.error(new TypeError(token));
    },
  });
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(body)));
  const result = await load();
  expect(result).toMatchObject({
    _tag: "Failure",
    failure: { retryable: true },
  });
  if (result._tag === "Failure") {
    expect(result.failure.message).not.toContain(token);
  }
});

const connection = { profileId: "123", accessToken: token };

it("separates unique reach from daily observations and preserves missing days", () => {
  const result = summarizePeriod("2026-02-01", "2026-02-03", [
    [
      { name: "reach", total_value: { value: 8 } },
      {
        name: "reach",
        values: [
          { value: 5, end_time: "2026-02-02T08:00:00Z" },
          { value: 6, end_time: "2026-02-03T08:00:00Z" },
        ],
      },
      {
        name: "follower_count",
        values: [
          { value: 9, end_time: "2026-02-02T08:00:00Z" },
          { value: 0, end_time: "2026-02-02T08:00:00Z" },
          { value: 1, end_time: "invalid" },
        ],
      },
    ],
  ]);
  expect(result.totals).toMatchObject({ reach: 8, followersGained: null });
  expect(result.points.map((p) => p.followersGained)).toEqual([0, null]);
  expect(result.missing).toMatchObject({
    followersGained: "incomplete_period",
    engagements: "not_reported",
  });
});

it("only sums complete additive metrics across adjacent 30 day windows", () => {
  const ranges = reportingWindows("2026-01-01", "2026-04-01");
  expect(ranges).toEqual([
    { since: "2026-01-01", until: "2026-01-31" },
    { since: "2026-01-31", until: "2026-03-02" },
    { since: "2026-03-02", until: "2026-04-01" },
  ]);
  const result = summarizePeriod(
    "2026-01-01",
    "2026-04-01",
    ranges.map((_, i) => [
      { name: "reach", total_value: { value: 5 } },
      { name: "views", total_value: { value: i } },
      ...(i ? [{ name: "profile_views", total_value: { value: 3 } }] : []),
    ])
  );
  expect(result.points).toHaveLength(90);
  expect(result.totals).toMatchObject({
    reach: null,
    impressions: 3,
    profileViews: null,
  });
  expect(result.missing).toMatchObject({
    reach: "unique_reach_unavailable",
    profileViews: "incomplete_period",
  });
});

it("avoids requesting comparisons outside the history window", async () => {
  const request = vi.fn();
  vi.stubGlobal("fetch", request);
  const previous = await Effect.runPromise(
    instagramPeriod(connection, { since: "2001-01-01", until: "2001-04-01" })
  );
  expect(previous.missing?.reach).toBe("outside_history");
  expect(request).not.toHaveBeenCalled();
});

it("requests separate series and totals using exclusive UTC boundaries", async () => {
  const until = new Date().toISOString().slice(0, 10);
  const since = new Date(Date.parse(until) - 86_400_000)
    .toISOString()
    .slice(0, 10);
  const request = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({ data: [{ name: "views", total_value: { value: 0 } }] })
    )
    .mockResolvedValueOnce(
      Response.json({
        data: [
          { name: "follower_count", values: [{ value: 0, end_time: until }] },
        ],
      })
    );
  vi.stubGlobal("fetch", request);
  const current = await Effect.runPromise(
    instagramPeriod(connection, { since, until })
  );
  expect(current.totals).toMatchObject({ followersGained: 0, impressions: 0 });
  expect(
    request.mock.calls.map(([url]) => url.searchParams.get("metric_type"))
  ).toEqual(["total_value", "time_series"]);
  expect(request.mock.calls[0]?.[0].searchParams.get("until")).toBe(
    String(Date.parse(until) / 1000)
  );
});

it("deduplicates media across complete pages without following provider URLs", async () => {
  const item = {
    id: "a",
    timestamp: "2026-01-01T00:00:00Z",
    media_type: "IMAGE",
  };
  const paging = {
    next: "https://other.example/?token=secret",
    cursors: { after: "opaque" },
  };
  const request = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ data: [item], paging }))
    .mockResolvedValueOnce(
      Response.json({ data: [item, { ...item, id: "b" }] })
    )
    .mockImplementation(() =>
      Promise.resolve(
        Response.json({ data: [{ name: "likes", values: [{ value: 2 }] }] })
      )
    );
  vi.stubGlobal("fetch", request);
  const posts = await Effect.runPromise(recentMetaMedia(connection, 50));
  expect(posts.map((p) => p.id)).toEqual(["a", "b"]);
  expect(posts[0]?.engagements).toBeNull();
  expect(request).toHaveBeenCalledTimes(4);
  expect(
    request.mock.calls.every(
      ([url]) => url.origin === "https://graph.instagram.com"
    )
  ).toBe(true);
  expect(request.mock.calls[1]?.[0].searchParams.get("after")).toBe("opaque");
  expect(
    mediaTotals([{ name: "total_interactions", values: [{ value: 0 }] }])
      .engagements
  ).toBe(0);
});

it("rejects malformed publication times before loading media insights", async () => {
  const request = vi.fn().mockResolvedValueOnce(
    Response.json({
      data: [{ id: "a", timestamp: "invalid", media_type: "IMAGE" }],
    })
  );
  vi.stubGlobal("fetch", request);
  expect(
    await Effect.runPromise(Effect.result(recentMetaMedia(connection, 1)))
  ).toMatchObject({ failure: { retryable: false } });
  expect(request).toHaveBeenCalledTimes(1);
});

it("keeps available days of a 60 day comparison without reporting partial totals", async () => {
  vi.useFakeTimers({
    toFake: ["Date"],
    now: Date.parse("2026-04-01T12:00:00Z"),
  });
  const today = Date.parse("2026-04-01");
  const ago = (days: number) =>
    new Date(today - days * 86_400_000).toISOString().slice(0, 10);
  const request = vi.fn().mockResolvedValueOnce(
    Response.json({
      data: [
        {
          name: "reach",
          values: [
            { end_time: ago(90), value: 8 },
            { end_time: ago(89), value: 0 },
            { end_time: ago(60), value: 3 },
          ],
        },
      ],
    })
  );
  vi.stubGlobal("fetch", request);
  const previous = await Effect.runPromise(
    instagramPeriod(connection, { since: ago(120), until: ago(60) })
  );
  expect(previous.points).toHaveLength(60);
  expect(previous.points[29]?.reach).toBeNull();
  expect(previous.points[30]?.reach).toBe(0);
  expect(previous.points[59]?.reach).toBe(3);
  expect(previous.totals.reach).toBeNull();
  expect(previous.missing?.reach).toBe("outside_history");
  expect(request).toHaveBeenCalledTimes(1);
  expect(request.mock.calls[0]?.[0].searchParams.get("since")).toBe(
    String(Date.parse(ago(90)) / 1000)
  );
});

const original = {
  id: "1234",
  timestamp: "2026-01-01T00:00:00Z",
  media_type: "IMAGE",
};
it.each([
  { media_type: "VIDEO" },
  { timestamp: "2026-01-02T00:00:00Z" },
])("rejects conflicting media pages before requesting post statistics %o", async (change) => {
  const request = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({
        data: [original],
        paging: { next: "next", cursors: { after: "second" } },
      })
    )
    .mockResolvedValueOnce(
      Response.json({ data: [{ ...original, ...change }] })
    );
  vi.stubGlobal("fetch", request);
  expect(
    await Effect.runPromise(Effect.result(recentMetaMedia(connection, 2)))
  ).toMatchObject({ failure: { retryable: false } });
  expect(request).toHaveBeenCalledTimes(2);
});

it.each([
  -1,
  1.5,
  Number.MAX_SAFE_INTEGER + 1,
])("rejects invalid Instagram counts %s", async (value) => {
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(Response.json({ data: [original] }))
      .mockResolvedValueOnce(
        Response.json({ data: [{ name: "views", values: [{ value }] }] })
      )
  );
  expect(
    await Effect.runPromise(Effect.result(recentMetaMedia(connection, 1)))
  ).toMatchObject({ failure: { retryable: false } });
});

it.each([
  "INSTAGRAM",
  "THREADS",
])("rejects incomplete %s rankings before requesting metrics", async (platform) => {
  for (const mode of ["missing", "repeated", "exhausted"]) {
    let page = 0;
    const request = vi.fn(async (url: URL) => {
      if (url.pathname.endsWith("/insights")) {
        throw new Error("Unexpected post metric lookup");
      }
      page++;
      return Response.json({
        data: [{ ...original, owner: { id: connection.profileId } }],
        paging: {
          next: "next",
          cursors:
            mode === "missing"
              ? undefined
              : { after: mode === "repeated" ? "same" : String(page) },
        },
      });
    });
    vi.stubGlobal("fetch", request);
    const result = await Effect.runPromise(
      Effect.result(recentMetaMedia({ ...connection, platform }, 50))
    );
    expect(result, mode).toMatchObject({ failure: { retryable: false } });
    expect(request).toHaveBeenCalledTimes(
      mode === "missing" ? 1 : mode === "repeated" ? 2 : 10
    );
  }
});

it.each([
  [
    "INSTAGRAM",
    "https://www.instagram.com/reel/xyz/?token=hidden",
    "https://www.instagram.com/reel/xyz/",
  ],
  [
    "THREADS",
    "https://www.threads.net/@writer/post/xyz#private",
    "https://www.threads.net/@writer/post/xyz",
  ],
  [
    "THREADS",
    "https://www.threads.com/@writer/post/xyz",
    "https://www.threads.com/@writer/post/xyz",
  ],
  ["INSTAGRAM", "https://other.example/p/abc", null],
  ["INSTAGRAM", "https://www.instagram.com/redirect?url=other", null],
  ["THREADS", "https://www.instagram.com/p/xyz", null],
  ["THREADS", "https://secret@threads.net/@person/post/xyz", null],
])("keeps only direct %s publication links from %s", async (platform, permalink, expected) => {
  const request = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({
        data: [{ ...original, owner: { id: connection.profileId }, permalink }],
      })
    )
    .mockResolvedValueOnce(Response.json({ data: [] }));
  vi.stubGlobal("fetch", request);
  const result = await Effect.runPromise(
    recentMetaMedia({ ...connection, platform: platform! }, 1)
  );
  expect(result[0]?.permalink).toBe(expected);
});

it("accepts the requested number of unique posts despite a next page", async () => {
  const request = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({
        data: [],
        paging: { next: "next", cursors: { after: "a" } },
      })
    )
    .mockResolvedValueOnce(
      Response.json({
        data: [original],
        paging: { next: "next", cursors: { after: "a" } },
      })
    )
    .mockResolvedValueOnce(Response.json({ data: [] }));
  vi.stubGlobal("fetch", request);
  expect(await Effect.runPromise(recentMetaMedia(connection, 1))).toMatchObject(
    [{ id: original.id }]
  );
  expect(request).toHaveBeenCalledTimes(3);
});
