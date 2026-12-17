import { Effect } from "effect";
import { afterEach, expect, it, vi } from "vitest";
import { linkedinPeriod, linkedinPosts } from "./linkedin-insights";

const page = {
  targetType: "organization",
  profileId: "urn:li:organization:12",
  accessToken: "fixture",
};
const member = {
  targetType: "member",
  profileId: "user",
  accessToken: "fixture",
};
const range = { since: "2026-05-01", until: "2026-05-03" };
const post = { id: "urn:li:ugcPost:789", publishedAt: "2026-05-01T01:00:00Z" };
const daily = {
  organizationalEntity: page.profileId,
  timeRange: { start: Date.parse(range.since), end: Date.parse("2026-05-02") },
  totalShareStatistics: {
    likeCount: 1,
    commentCount: 0,
    shareCount: 2,
    impressionCount: 0,
  },
};
afterEach(() => vi.unstubAllGlobals());

it("rejects conflicting destinations and malformed post URNs before dispatch", async () => {
  const request = vi.fn();
  vi.stubGlobal("fetch", request);
  await expect(
    Effect.runPromise(linkedinPeriod({ ...page, targetType: "member" }, range))
  ).rejects.toThrow();
  await expect(
    Effect.runPromise(linkedinPosts(page, [{ ...post, id: post.id + "&q=me" }]))
  ).rejects.toThrow();
  expect(request).not.toHaveBeenCalled();
});
it("checks the member subject before querying the bearer account", async () => {
  const request = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ sub: "another-member" }));
  vi.stubGlobal("fetch", request);
  await expect(
    Effect.runPromise(linkedinPeriod(member, range))
  ).rejects.toThrow();
  expect(request).toHaveBeenCalledTimes(1);
});
it("keeps unreported components and missing days null with tagged member metrics", async () => {
  vi.stubGlobal("fetch", async (url: URL) => {
    if (url.pathname === "/v2/userinfo") {
      return Response.json({ sub: member.profileId });
    }
    const metric = url.searchParams.get("queryType");
    return Response.json({
      elements:
        metric === "COMMENT"
          ? []
          : [
              {
                metricType: {
                  "com.linkedin.adsexternalapi.memberanalytics.v1.CreatorPostAnalyticsMetricTypeV1":
                    metric,
                },
                count: 0,
                dateRange: {
                  start: { year: 2026, month: 5, day: 1 },
                  end: { year: 2026, month: 5, day: 2 },
                },
              },
            ],
    });
  });
  const result = await Effect.runPromise(linkedinPeriod(member, range));
  expect(result.points).toMatchObject([
    { impressions: 0, engagements: null },
    { impressions: null, engagements: null },
  ]);
  expect(result.missing?.impressions).toBe("incomplete_period");
});
it("isolates UGC receipts from share queries and rejects foreign post results", async () => {
  const response = {
    organizationalEntity: page.profileId,
    ugcPost: post.id,
    totalShareStatistics: daily.totalShareStatistics,
  };
  const request = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ elements: [response] }))
    .mockResolvedValueOnce(
      Response.json({
        elements: [{ ...response, ugcPost: "urn:li:ugcPost:999" }],
      })
    );
  vi.stubGlobal("fetch", request);
  const result = await Effect.runPromise(linkedinPosts(page, [post]));
  expect(request.mock.calls[0]?.[0].searchParams.get("ugcPosts[0]")).toBe(
    post.id
  );
  expect(result).toMatchObject([
    { id: post.id, engagements: 3, impressions: 0 },
  ]);
  await expect(
    Effect.runPromise(linkedinPosts(page, [post]))
  ).rejects.toThrow();
});
it("rejects duplicate Page samples and results from a different organization", async () => {
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(Response.json({ elements: [daily, daily] }))
      .mockResolvedValueOnce(
        Response.json({
          elements: [
            { ...daily, organizationalEntity: "urn:li:organization:21" },
          ],
        })
      )
  );
  await expect(
    Effect.runPromise(linkedinPeriod(page, range))
  ).rejects.toThrow();
  await expect(
    Effect.runPromise(linkedinPeriod(page, range))
  ).rejects.toThrow();
});
