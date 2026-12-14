import { expect, it } from "vitest";
import { createReportHistory } from "./report-history";

it("distinguishes the same Google ad in two groups and commits a whole batch only once", () => {
  const accept = createReportHistory();
  const ad = { campaignId: "1", adGroupId: "2", adId: "12" };
  const other = { ...ad, adGroupId: "3" };
  expect(accept({ rows: [ad], nextCursor: "first" })).toBe(true);
  expect(accept({ rows: [other, ad], nextCursor: "second" })).toBe(false);
  expect(accept({ rows: [other], nextCursor: "second" })).toBe(true);
  expect(accept({ rows: [], nextCursor: "first" })).toBe(false);
  expect(accept({ rows: [], nextCursor: null })).toBe(true);
});

it("rejects duplicate Meta entities even within the first batch", () => {
  const accept = createReportHistory();
  expect(accept({ rows: [{ id: "1" }, { id: "1" }], nextCursor: null })).toBe(
    false
  );
  expect(accept({ rows: [{ id: "1" }], nextCursor: null })).toBe(true);
});
