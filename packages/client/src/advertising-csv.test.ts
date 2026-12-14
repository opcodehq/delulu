import { expect, it } from "vitest";
import { advertisingCsv } from "./advertising-csv.js";

it("exports every Google row across display pages without exposing the next cursor", () => {
  const csv = advertisingCsv({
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
  expect(csv).not.toContain("private");
});
