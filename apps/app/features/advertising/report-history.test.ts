import { expect, it } from "vitest";
import { createReportHistory } from "./report-history";

it("distinguishes the same Google ad in two groups and commits a whole batch only once", () => {
  const accept = createReportHistory();
  const ad = { campaignId: "1", adGroupId: "2", adId: "12", spend: "0" };
  const other = { ...ad, adGroupId: "3" };
  expect(accept({ rows: [ad], nextCursor: "first" })).not.toBeNull();
  expect(accept({ rows: [other, ad], nextCursor: "second" })).toBeNull();
  expect(accept({ rows: [other], nextCursor: "second" })).not.toBeNull();
  expect(accept({ rows: [], nextCursor: "first" })).toBeNull();
  expect(accept({ rows: [], nextCursor: null })).not.toBeNull();
});

it("rejects duplicate Meta entities even within the first batch", () => {
  const accept = createReportHistory();
  expect(
    accept({
      rows: [
        { id: "1", spend: null },
        { id: "1", spend: null },
      ],
      nextCursor: null,
    })
  ).toBeNull();
  expect(
    accept({ rows: [{ id: "1", spend: null }], nextCursor: null })
  ).not.toBeNull();
});

it("totals spend across accepted pages without rounding or counting a retry twice", () => {
  const accept = createReportHistory();
  const one = { id: "1", spend: "9007199254740993.99" };
  const two = { id: "2", spend: "0.010001" };
  expect(accept({ rows: [], nextCursor: "start" })).toEqual({
    count: 0,
    spend: null,
  });
  expect(accept({ rows: [one], nextCursor: "more" })).toEqual({
    count: 1,
    spend: one.spend,
  });
  expect(accept({ rows: [two, one], nextCursor: null })).toBeNull();
  expect(accept({ rows: [two], nextCursor: "start" })).toBeNull();
  expect(accept({ rows: [two], nextCursor: null })).toEqual({
    count: 2,
    spend: "9007199254740994.000001",
  });
});

it("distinguishes zero spend from missing data for the whole run", () => {
  const accept = createReportHistory();
  expect(
    accept({ rows: [{ id: "1", spend: "0.000000" }], nextCursor: "a" })
  ).toEqual({ count: 1, spend: "0.000000" });
  expect(accept({ rows: [{ id: "2", spend: null }], nextCursor: "b" })).toEqual(
    { count: 2, spend: null }
  );
  expect(accept({ rows: [{ id: "3", spend: "3" }], nextCursor: null })).toEqual(
    { count: 3, spend: null }
  );
});

it("includes all 10,000 Google rows even when only the first 25 are visible", () => {
  const accept = createReportHistory();
  const rows = Array.from({ length: 10_000 }, (_, index) => ({
    campaignId: "1",
    adGroupId: String(index + 1),
    adId: null,
    spend: "0.000001",
  }));
  expect(accept({ rows, nextCursor: "more" })).toEqual({
    count: 10_000,
    spend: "0.010000",
  });
  expect(accept({ rows: [], nextCursor: null })).toEqual({
    count: 10_000,
    spend: "0.010000",
  });
});

it("counts each daily observation once across report pages", () => {
  const accept = createReportHistory();
  const row = { id: "1", date: "2026-02-01", spend: "0.10" };
  expect(accept({ rows: [row], nextCursor: "more" })).toEqual({
    count: 1,
    spend: "0.10",
  });
  expect(accept({ rows: [row], nextCursor: null })).toBeNull();
  expect(
    accept({ rows: [{ ...row, date: "2026-02-02" }], nextCursor: null })
  ).toEqual({ count: 2, spend: "0.20" });
});
