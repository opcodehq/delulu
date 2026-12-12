import { expect, it } from "vitest";
import { reportingRange } from "./analytics";

it("uses completed calendar days across both Pacific clock changes", () => {
  expect(reportingRange(new Date("2026-03-09T06:59:59Z"), 1, true)).toEqual({
    since: "2026-03-07",
    until: "2026-03-08",
    previousSince: "2026-03-06",
  });
  expect(reportingRange(new Date("2026-03-09T07:00:00Z"), 1, true)).toEqual({
    since: "2026-03-08",
    until: "2026-03-09",
    previousSince: "2026-03-07",
  });
  expect(reportingRange(new Date("2026-11-02T07:59:59Z"), 1, true).until).toBe(
    "2026-11-01"
  );
  expect(reportingRange(new Date("2026-11-02T07:59:59Z"), 1, false).until).toBe(
    "2026-11-02"
  );
});
