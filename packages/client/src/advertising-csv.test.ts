import { expect, it } from "vitest";
import { advertisingCsv } from "./advertising-csv.js";

it.each([
  undefined,
  "day",
] as const)("exports Google rows with breakdown %s without exposing the next cursor", (breakdown) => {
  const csv = advertisingCsv({
    breakdown,
    account: {
      customerId: "22",
      loginCustomerId: null,
      name: null,
      testAccount: false,
      status: "ENABLED",
      manager: false,
      timeZone: "UTC",
      currency: "USD",
    },
    since: "2026-02-01",
    until: "2026-02-07",
    level: "campaign",
    fetchedAt: 0,
    nextCursor: "private",
    rows: Array.from({ length: 26 }, (_, index) => ({
      date: breakdown ? "2026-02-04" : undefined,
      campaignId: String(index + 1),
      campaignName: ' @sale, "new"',
      adGroupId: null,
      adGroupName: null,
      adId: null,
      adType: null,
      adName: null,
      costMicros: "9007199254740993",
      spend: "9007199254.740993",
      impressions: "0",
      clicks: null,
      conversions: 0,
      conversionsValue: -1.2,
    })),
  });
  const lines = csv.trimEnd().split("\r\n");
  expect(lines).toHaveLength(27);
  expect(lines[26]).toContain(
    '1970-01-01T00:00:00.000Z,true,26,"\' @sale, ""new"""'
  );
  expect(lines[26]).toContain("9007199254.740993,0,,9007199254740993,0,-1.2");
  expect(lines[0]?.endsWith(",date")).toBe(Boolean(breakdown));
  expect(lines[26]?.endsWith(",2026-02-04")).toBe(Boolean(breakdown));
  expect(csv).not.toContain("private");
});

it("keeps the Meta report day with each account row across CSV pages", () => {
  const csv = advertisingCsv(
    {
      accountId: "act_42",
      currency: "USD",
      timeZone: "UTC",
      level: "account",
      since: "2026-02-01",
      until: "2026-02-28",
      breakdown: "day",
      fetchedAt: "2026-03-01T00:00:00Z",
      nextCursor: null,
      rows: [
        {
          id: "act_42",
          name: null,
          date: "2026-02-07",
          campaignId: null,
          adSetId: null,
          spend: "0",
          impressions: null,
          clicks: null,
          actions: [],
          attributionSetting: null,
        },
      ],
    },
    { header: false }
  );
  expect(csv.endsWith(",[],2026-02-07\r\n")).toBe(true);
});
