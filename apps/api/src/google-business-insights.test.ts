import { Effect } from "effect";
import { afterEach, expect, it, vi } from "vitest";
import { googleBusinessPeriod } from "./google-business-insights";

const location = { profileId: "locations/123", accessToken: "test" };
const range = { since: "2024-02-28", until: "2024-03-01" };
const date = { year: 2024, month: 2, day: 28 };
const series = (dailyMetric: string, datedValues: unknown[]) => ({
  dailyMetric,
  timeSeries: { datedValues },
});
const respond = (dailyMetricTimeSeries: unknown[]) => {
  const request = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({ multiDailyMetricTimeSeries: [{ dailyMetricTimeSeries }] })
    );
  vi.stubGlobal("fetch", request);
  return request;
};
afterEach(() => vi.unstubAllGlobals());

it("uses the inclusive final date across leap day and preserves omitted zero values", async () => {
  const request = respond(
    ["WEBSITE_CLICKS", "BUSINESS_DIRECTION_REQUESTS", "CALL_CLICKS"].map(
      (metric) => series(metric, [{ date }])
    )
  );
  const report = await Effect.runPromise(googleBusinessPeriod(location, range));
  const url = request.mock.calls[0]?.[0] as URL;
  expect(url.searchParams.get("dailyRange.end_date.day")).toBe("29");
  expect(url.searchParams.get("dailyRange.end_date.month")).toBe("2");
  expect(report.points).toMatchObject([
    { engagements: 0, impressions: null },
    { engagements: null, impressions: null },
  ]);
  expect(report.missing?.engagements).toBe("incomplete_period");
});
it("never totals a subset of impression surfaces", async () => {
  respond(
    [
      "BUSINESS_IMPRESSIONS_DESKTOP_MAPS",
      "BUSINESS_IMPRESSIONS_MOBILE_SEARCH",
      "BUSINESS_IMPRESSIONS_DESKTOP_SEARCH",
    ].map((metric) => series(metric, [{ date, value: "100" }]))
  );
  const report = await Effect.runPromise(googleBusinessPeriod(location, range));
  expect(report.points[0]?.impressions).toBeNull();
});
it.each([
  [{ date }, { date }],
  [{ date, value: "-1" }],
  [{ date, value: "9007199254740992" }],
  [{ date: { ...date, day: 30 } }],
  [{ date: { ...date, day: 27 } }],
])("rejects duplicate, malformed or misplaced observations %#", async (...points) => {
  respond([series("CALL_CLICKS", points)]);
  await expect(
    Effect.runPromise(googleBusinessPeriod(location, range))
  ).rejects.toThrow();
});
it("rejects arbitrary destination paths before adding credentials", async () => {
  const request = respond([]);
  await expect(
    Effect.runPromise(
      googleBusinessPeriod(
        { ...location, profileId: "locations/123?name=other" },
        range
      )
    )
  ).rejects.toThrow();
  expect(request).not.toHaveBeenCalled();
});
