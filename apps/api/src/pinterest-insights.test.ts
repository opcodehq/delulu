import { Effect } from "effect";
import { afterEach, expect, it, vi } from "vitest";
import { pinterestPeriod, pinterestPins } from "./pinterest-insights";

const account = { accessToken: "test", profileId: "creator" };
const day = (offset: number) =>
  new Date(Date.now() - offset * 86_400_000).toISOString().slice(0, 10);
const range = { since: day(2), until: day(0) };
const mock = () => {
  const request = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ username: account.profileId }));
  vi.stubGlobal("fetch", request);
  return request;
};
afterEach(() => vi.unstubAllGlobals());

it("distinguishes a reported zero from processing and estimates", async () => {
  const row = {
    date: day(2),
    data_status: "READY",
    metrics: { IMPRESSION: 0, ENGAGEMENT: 1 },
  };
  const request = mock().mockResolvedValueOnce(
    Response.json({
      all: {
        summary_metrics: { IMPRESSION: 500 },
        daily_metrics: [
          row,
          row,
          { ...row, date: day(1), data_status: "ESTIMATE" },
        ],
      },
    })
  );
  const data = await Effect.runPromise(pinterestPeriod(account, range));
  expect(data.points).toMatchObject([
    { impressions: 0, engagements: 1 },
    { impressions: null, engagements: null },
  ]);
  expect(data.totals.impressions).toBeNull();
  expect(data.missing?.impressions).toBe("incomplete_period");
  const url = request.mock.calls[1]?.[0];
  expect(url.searchParams.get("start_date")).toBe(day(2));
  expect(url.searchParams.get("end_date")).toBe(day(1));
});

it("keeps a wholly expired comparison unavailable without any provider request", async () => {
  const request = vi.fn();
  vi.stubGlobal("fetch", request);
  const data = await Effect.runPromise(
    pinterestPeriod(account, { since: day(180), until: day(90) })
  );
  expect(data.missing?.engagements).toBe("outside_history");
  expect(request).not.toHaveBeenCalled();
});

it("stops before reading another account", async () => {
  const request = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ username: "other" }));
  vi.stubGlobal("fetch", request);
  expect(
    await Effect.runPromise(Effect.result(pinterestPins(account, range)))
  ).toMatchObject({ failure: { retryable: false } });
  expect(request).toHaveBeenCalledTimes(1);
});

const row = {
  metrics: { IMPRESSION: 200, ENGAGEMENT: 0 },
  data_status: { IMPRESSION: "PROCESSING", ENGAGEMENT: "READY" },
};
it("omits deleted and non-owned Pins without losing available metrics", async () => {
  mock()
    .mockResolvedValueOnce(
      Response.json({
        sort_by: "ENGAGEMENT",
        pins: ["1", "2", "3"].map((pin_id) => ({ ...row, pin_id })),
      })
    )
    .mockImplementation(async (url: URL) => {
      const id = url.pathname.split("/").at(-1);
      return id === "1"
        ? new Response(null, { status: 404 })
        : Response.json({
            id,
            is_owner: id === "3",
            created_at: "2026-01-01T00:00:00Z",
          });
    });
  const result = await Effect.runPromise(pinterestPins(account, range));
  expect(result).toMatchObject([
    { id: "3", impressions: null, engagements: 0 },
  ]);
});

it("never swallows permission denial when retrieving Pin details", async () => {
  mock()
    .mockResolvedValueOnce(
      Response.json({
        sort_by: "ENGAGEMENT",
        pins: [{ ...row, pin_id: "123" }],
      })
    )
    .mockResolvedValueOnce(new Response(null, { status: 403 }));
  expect(
    await Effect.runPromise(Effect.result(pinterestPins(account, range)))
  ).toMatchObject({ failure: { retryable: false } });
});

it("keeps usable daily observations when the comparison starts before retained history", async () => {
  const request = mock().mockResolvedValueOnce(
    Response.json({
      all: {
        daily_metrics: Array.from({ length: 30 }, (_, i) => ({
          date: day(90 - i),
          data_status: "READY",
          metrics: { IMPRESSION: i, ENGAGEMENT: 0 },
        })),
      },
    })
  );
  const result = await Effect.runPromise(
    pinterestPeriod(account, { since: day(120), until: day(60) })
  );
  expect(result.points).toHaveLength(60);
  expect(result.points[29]).toMatchObject({
    date: day(91),
    impressions: null,
    engagements: null,
  });
  expect(result.points[30]).toMatchObject({
    date: day(90),
    impressions: 0,
    engagements: 0,
  });
  expect(result.points[59]).toMatchObject({
    date: day(61),
    impressions: 29,
    engagements: 0,
  });
  expect(result.totals).toMatchObject({ impressions: null, engagements: null });
  expect(result.missing).toMatchObject({
    impressions: "outside_history",
    engagements: "outside_history",
  });
  const url = request.mock.calls[1]?.[0];
  expect(url.searchParams.get("start_date")).toBe(day(90));
  expect(url.searchParams.get("end_date")).toBe(day(61));
});

it("rejects provider rows older than the clipped Pinterest request", async () => {
  mock().mockResolvedValueOnce(
    Response.json({
      all: {
        daily_metrics: [
          { date: day(91), data_status: "READY", metrics: { IMPRESSION: 1 } },
        ],
      },
    })
  );
  expect(
    await Effect.runPromise(
      Effect.result(
        pinterestPeriod(account, { since: day(92), until: day(46) })
      )
    )
  ).toMatchObject({ failure: { retryable: false } });
});
