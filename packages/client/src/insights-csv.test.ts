import type { LiveInsights } from "@delulu/core/domain/analytics";
import { expect, it } from "vitest";
import { insightsCsv } from "./insights-csv.js";

const totals = {
  impressions: 0,
  engagements: 3,
  reach: null,
  followersGained: null,
  profileViews: null,
};
const period = {
  since: "2026-02-01",
  until: "2026-02-02",
  totals,
  points: [{ date: "2026-02-01", ...totals }],
};
const report: LiveInsights = {
  reporting: {
    platform: "LINKEDIN",
    timeZone: "UTC",
    interval: "day",
    unit: "count",
    endExclusive: true,
    maxWindowDays: 90,
    freshSeconds: 3600,
    definitions: {},
    ranking: "Interactions",
  },
  cachedAt: "2026-02-03T00:00:00Z",
  stale: false,
  current: period,
  previous: period,
  percentageChange: { ...totals, engagements: -50 },
  topPosts: [
    {
      id: "urn:li:share:123",
      publishedAt: "2026-02-01T00:00:00Z",
      caption: '=SUM(1,2)\r\n"Quoted" ✓',
      permalink: null,
      receipt: { postId: "local", targetId: "target" },
      mediaType: "POST",
      impressions: 1,
      reach: null,
      engagements: 0,
    },
  ],
};
it("quotes Unicode captions and neutralizes formula text while preserving numeric negatives", () => {
  const csv = insightsCsv("ws", " @account", report);
  expect(csv).toContain("ws,' @account,LINKEDIN");
  expect(csv).toContain(',"\'=SUM(1,2)\r\n""Quoted"" ✓",Interactions,');
  expect(csv).toContain(",percentage_change,2026-02-01,2026-02-02,,0,-50,,,");
  expect(csv).toContain("urn:li:share:123,local,target,");
});
it("keeps both periods aligned to the header and preserves zeros, blanks and stale status", () => {
  const csv = insightsCsv("ws", "account", {
    ...report,
    stale: true,
    topPosts: [],
  });
  const [header, ...rows] = csv.trimEnd().split("\r\n");
  expect(rows).toHaveLength(5);
  for (const row of rows) {
    expect(row.split(",")).toHaveLength(header!.split(",").length);
    expect(row).toContain(",UTC,true,");
  }
  expect(rows[1]).toContain(",2026-02-01,0,3,,,");
  expect(rows[2]).toContain(",previous,total,");
});
