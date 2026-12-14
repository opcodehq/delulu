import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
import { type CliRunner, withCliApi } from "./cli-fixture.js";

const path =
  "/v1/workspaces/ws/analytics/connections/channel/insights?windowDays=1";
function withInsights(
  reportedDays: number,
  check: (
    run: CliRunner,
    home: string,
    baseUrl: string,
    calls: string[]
  ) => Promise<void>
) {
  const calls: string[] = [];

  const period = {
    since: "2026-05-02",
    until: "2026-05-03",
    totals,
    points: [],
  };
  return withCliApi(
    (request, response) => {
      calls.push(request.url ?? "");
      if (request.method !== "GET" || request.url !== path) {
        response.writeHead(404).end();
        return;
      }
      response.setHeader("Content-Type", "application/json");
      response.end(
        JSON.stringify({
          reporting: {
            workspaceId: "ws",
            connectionId: "channel",
            windowDays: reportedDays,
            platform: "YOUTUBE",
            timeZone: "America/Los_Angeles",
            interval: "day",
            unit: "count",
            endExclusive: true,
            maxWindowDays: 90,
            historyStart: null,
            freshSeconds: 3600,
            definitions: { impressions: "Views" },
            ranking: "Top videos",
          },
          current: period,
          previous: { ...period, since: "2026-05-01", until: "2026-05-02" },
          percentageChange: totals,
          topPosts: [],
          stale: true,
          cachedAt: "2026-05-03T00:00:00Z",
        })
      );
    },
    async (invoke, home, baseUrl) => {
      const run = (...args: string[]) =>
        invoke("insights", "channel", "--days", "1", ...args);
      await check(run, home, baseUrl, calls);
    }
  );
}
const totals = {
  impressions: 0,
  reach: null,
  profileViews: null,
  followersGained: 0,
  engagements: 0,
};

it("reads insights for the selected workspace and window without losing nulls", async () => {
  await withInsights(1, async (run, _home, baseUrl, calls) => {
    expect((await fetch(baseUrl, { method: "HEAD" })).status).toBe(401);
    expect((await fetch(baseUrl + path)).status).toBe(401);
    expect(calls).toEqual([]);
    const { stdout } = await run();
    expect(calls).toEqual([path]);
    expect(JSON.parse(stdout)).toMatchObject({
      status: "ok",
      summary: { timeZone: "America/Los_Angeles", stale: true },
      data: { current: { totals } },
    });
  });
}, 10_000);
it("exports both periods and preserves an existing CSV", async () => {
  await withInsights(1, async (run, home) => {
    const file = join(home, "insights.csv");
    await run("--csv", file);
    const csv = await readFile(file, "utf8");
    expect(csv).toContain(
      "ws,channel,YOUTUBE,America/Los_Angeles,true,2026-05-03T00:00:00Z,current,total,2026-05-02,2026-05-03,,0,0,,0,"
    );
    expect(csv).toContain(",previous,total,2026-05-01,2026-05-02,");
    await expect(run("--csv", file)).rejects.toThrow();
    expect(await readFile(file, "utf8")).toBe(csv);
  });
}, 15_000);
it("rejects a mismatched window for both CSV and JSON", async () => {
  await withInsights(7, async (run, home) => {
    const wrong = join(home, "wrong.csv");
    await expect(run("--csv", wrong)).rejects.toThrow();
    await expect(readFile(wrong)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(run()).rejects.toThrow();
  });
}, 15_000);
