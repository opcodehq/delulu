import { describe, expect, it } from "vitest";
import { parseFixturePort } from "./fixture-origin";

describe("isolated browser fixture origin", () => {
  it("preserves the default and accepts a dedicated local test port", () => {
    expect(parseFixturePort()).toBe(4180);
    expect(parseFixturePort("4182")).toBe(4182);
  });
  it.each([
    "",
    "0",
    "80",
    "65536",
    "-4180",
    "4180.5",
    "4180/path",
    "4180 --host 0.0.0.0",
    "https://example.test",
    " 4180",
  ])("rejects malformed port %s", (value) => {
    expect(() => parseFixturePort(value)).toThrow("DELULU_BROWSER_PORT");
  });
});
