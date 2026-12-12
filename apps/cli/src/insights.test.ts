import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { expect, it } from "vitest";

it("exports insights for the selected workspace and window without losing nulls", async () => {
  const home = await mkdtemp(join(tmpdir(), "delulu-insights-"));
  const calls: string[] = [];
  const totals = {
    impressions: 0,
    reach: null,
    profileViews: null,
    followersGained: 0,
    engagements: 0,
  };
  const period = {
    since: "2026-05-02",
    until: "2026-05-03",
    totals,
    points: [],
  };
  const server = createServer((request, response) => {
    calls.push(request.url ?? "");
    response.setHeader("Content-Type", "application/json");
    response.end(
      JSON.stringify({
        reporting: {
          platform: "YOUTUBE",
          timeZone: "America/Los_Angeles",
          interval: "day",
          unit: "count",
          endExclusive: true,
          maxWindowDays: 90,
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
  });
  try {
    const dir = join(home, ".config", "delulu");
    await mkdir(dir, { recursive: true });
    await writeFile(
      join(dir, "credentials.json"),
      JSON.stringify({ accessToken: "fixture" })
    );
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") {
      throw new Error("Missing local listener");
    }
    const { stdout } = await promisify(execFile)(
      process.execPath,
      [
        resolve(import.meta.dirname, "../dist/index.js"),
        "--api-url",
        `http://127.0.0.1:${address.port}`,
        "--json",
        "--workspace",
        "ws",
        "insights",
        "channel",
        "--days",
        "1",
      ],
      {
        env: { ...process.env, HOME: home, DELULU_TELEMETRY_DISABLED: "1" },
        timeout: 5000,
      }
    );
    expect(calls).toEqual([
      "/v1/workspaces/ws/analytics/connections/channel/insights?windowDays=1",
    ]);
    expect(JSON.parse(stdout)).toMatchObject({
      status: "ok",
      summary: { timeZone: "America/Los_Angeles", stale: true },
      data: { current: { totals } },
    });
  } finally {
    server.close();
    await rm(home, { recursive: true, force: true });
  }
}, 10_000);
