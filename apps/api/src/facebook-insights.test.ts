import { Effect } from "effect";
import { afterEach, expect, it, vi } from "vitest";
import { facebookPeriod, facebookPosts } from "./facebook-insights";

const page = { profileId: "123", accessToken: "test-page" };
const range = { since: "2026-03-08", until: "2026-03-10" };
afterEach(() => vi.unstubAllGlobals());
const mock = (data: unknown[]) => {
  const request = vi.fn().mockResolvedValueOnce(Response.json({ data }));
  vi.stubGlobal("fetch", request);
  return request;
};
const first = { value: 3, end_time: "2026-03-09T07:00:00+0000" };
const second = { value: 0, end_time: "2026-03-10T07:00:00+0000" };
it("uses completed Pacific days without summing daily unique viewers or filling delayed counts", async () => {
  const request = mock([
    {
      name: "page_total_media_view_unique",
      period: "day",
      values: [first, second],
    },
    { name: "page_media_view", period: "day", values: [first, first, second] },
    { name: "page_post_engagements", period: "day", values: [first] },
  ]);
  const report = await Effect.runPromise(facebookPeriod(page, range));
  const params = request.mock.calls[0]?.[0].searchParams;
  expect(Number(params.get("until")) - Number(params.get("since"))).toBe(
    47 * 3600
  );
  expect(params.get("metric")).toContain("page_total_media_view_unique");
  expect(params.get("metric")).not.toContain("page_impressions");
  expect(report.totals).toMatchObject({
    reach: null,
    impressions: 3,
    engagements: null,
  });
  expect(report.points).toMatchObject([
    { date: "2026-03-08", reach: 3 },
    { date: "2026-03-09", reach: 0, impressions: 0 },
  ]);
  expect(report.missing).toMatchObject({
    reach: "unique_reach_unavailable",
    engagements: "incomplete_period",
  });
});
it("rejects conflicting daily values", async () => {
  mock([
    {
      name: "page_media_view",
      period: "day",
      values: [first, { ...first, value: 4 }],
    },
  ]);
  expect(
    await Effect.runPromise(Effect.result(facebookPeriod(page, range)))
  ).toMatchObject({ failure: { retryable: false } });
});
it("does not attach another Page's published post to a workspace receipt", async () => {
  mock([{ id: "987_456", created_time: "2026-01-02T12:00:00Z" }]);
  expect(
    await Effect.runPromise(Effect.result(facebookPosts(page)))
  ).toMatchObject({ failure: { retryable: false } });
});
it("retains zero reactions and omits untrusted permalinks and unavailable counts", async () => {
  const request = mock([
    {
      id: "123_456",
      created_time: "2026-01-02T12:00:00Z",
      permalink_url: "https://facebook.com.example.net/",
      insights: {
        data: [
          {
            period: "lifetime",
            name: "post_reactions_by_type_total",
            values: [{ value: { like: 0 } }],
          },
          { period: "lifetime", name: "post_media_view", values: [] },
        ],
      },
    },
  ]);
  expect(await Effect.runPromise(facebookPosts(page))).toMatchObject([
    { id: "123_456", engagements: 0, impressions: null, permalink: null },
  ]);
  expect(request.mock.calls[0]?.[0].searchParams.get("fields")).toContain(
    "post_reactions_by_type_total"
  );
});

it("reads 90 Pacific days in adjacent windows and ignores out-of-window revisions", async () => {
  const request = vi.fn(async (url: URL) => {
    const start = Number(url.searchParams.get("since")) * 1000;
    const values = Array.from({ length: 31 }, (_, index) => ({
      value: index === 0 ? 500 : 1,
      end_time: new Date(start + index * 86_400_000).toISOString(),
    }));
    return Response.json({
      data: [{ name: "page_media_view", period: "day", values }],
    });
  });
  vi.stubGlobal("fetch", request);
  const report = await Effect.runPromise(
    facebookPeriod(page, { since: "2026-05-01", until: "2026-07-30" })
  );
  expect(request).toHaveBeenCalledTimes(3);
  expect(
    request.mock.calls.map(([url]) =>
      ["since", "until"].map((key) =>
        new Date(Number(url.searchParams.get(key)) * 1000)
          .toISOString()
          .slice(0, 10)
      )
    )
  ).toEqual([
    ["2026-05-01", "2026-05-31"],
    ["2026-05-31", "2026-06-30"],
    ["2026-06-30", "2026-07-30"],
  ]);
  expect(report.totals.impressions).toBe(90);
  expect(report.points).toHaveLength(90);
});

it("does not serve a partial report after throttling a later window", async () => {
  const request = mock([]);
  request.mockResolvedValueOnce(new Response(null, { status: 429 }));
  expect(
    await Effect.runPromise(
      Effect.result(
        facebookPeriod(page, { since: "2026-05-01", until: "2026-07-30" })
      )
    )
  ).toMatchObject({ failure: { retryable: true } });
  expect(request).toHaveBeenCalledTimes(2);
});

it("rejects counts that overflow when days are combined", async () => {
  mock([
    {
      name: "page_media_view",
      period: "day",
      values: [
        { ...first, value: Number.MAX_SAFE_INTEGER },
        { ...second, value: 1 },
      ],
    },
  ]);
  expect(
    await Effect.runPromise(Effect.result(facebookPeriod(page, range)))
  ).toMatchObject({ failure: { retryable: false } });
});

const feedPost = { id: "123_456", created_time: "2026-05-01T12:00:00Z" };
it("rejects conflicting duplicates instead of overwriting a ranked post", async () => {
  mock([feedPost, { ...feedPost, message: "changed" }]);
  expect(
    await Effect.runPromise(Effect.result(facebookPosts(page)))
  ).toMatchObject({ failure: { retryable: false } });
});
it("rejects reaction totals beyond safe integer precision", async () => {
  mock([
    {
      ...feedPost,
      insights: {
        data: [
          {
            name: "post_reactions_by_type_total",
            period: "lifetime",
            values: [{ value: { like: Number.MAX_SAFE_INTEGER, love: 1 } }],
          },
        ],
      },
    },
  ]);
  expect(
    await Effect.runPromise(Effect.result(facebookPosts(page)))
  ).toMatchObject({ failure: { retryable: false } });
});

it("deduplicates matching posts and only exports direct Facebook links", async () => {
  const row = {
    ...feedPost,
    permalink_url:
      "https://www.facebook.com/123/posts/456?access_token=private",
  };
  mock([
    row,
    row,
    {
      ...feedPost,
      id: "123_789",
      permalink_url: "https://facebook.com/l.php?u=external",
    },
  ]);
  expect(await Effect.runPromise(facebookPosts(page))).toMatchObject([
    { id: "123_456", permalink: "https://www.facebook.com/123/posts/456" },
    { id: "123_789", permalink: null },
  ]);
});
