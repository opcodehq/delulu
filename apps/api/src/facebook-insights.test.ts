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
