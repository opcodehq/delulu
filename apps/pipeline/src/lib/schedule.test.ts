import { describe, expect, it } from "vitest";
import { combine, suggestedTimes } from "./schedule.ts";

const suggest = (now: Date) =>
  suggestedTimes(now).map(({ label, time }) => [label, time.getTime()]);

describe("suggestedTimes", () => {
  it("offers this evening, tomorrow and Monday on a weekday morning", () => {
    expect(suggest(new Date(2026, 5, 10, 10, 20))).toEqual([
      ["This evening", new Date(2026, 5, 10, 18).getTime()],
      ["Tomorrow morning", new Date(2026, 5, 11, 9).getTime()],
      ["Next Monday", new Date(2026, 5, 15, 9).getTime()],
    ]);
  });

  it("drops this evening once it has started", () => {
    expect(suggest(new Date(2026, 5, 10, 18))[0]?.[0]).toBe("Tomorrow morning");
  });

  it("does not offer Monday twice on a Sunday", () => {
    expect(suggest(new Date(2026, 5, 14, 20))).toEqual([
      ["Tomorrow morning", new Date(2026, 5, 15, 9).getTime()],
    ]);
  });
});

describe("combine", () => {
  it("keeps the day and takes the time", () => {
    expect(combine(new Date(2026, 5, 10, 23, 59), "07:30")).toEqual(
      new Date(2026, 5, 10, 7, 30)
    );
  });

  it("is not a valid date while the time is empty", () => {
    expect(combine(new Date(2026, 5, 10), "").getTime()).toBeNaN();
  });
});
