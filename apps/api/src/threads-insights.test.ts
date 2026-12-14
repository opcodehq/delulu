import { Effect } from "effect";
import { afterEach, expect, it, vi } from "vitest";
import { recentMetaMedia } from "./live-insights";
import { threadsPeriod } from "./threads-insights";

const account = {
  platform: "THREADS",
  profileId: "123",
  accessToken: "fixture",
};
afterEach(() => vi.unstubAllGlobals());

it.each([
  ["2026-03-08", "2026-03-09", 23],
  ["2026-11-01", "2026-11-02", 25],
] as const)("queries %s as a full Pacific day and preserves missing actions", async (since, until, hours) => {
  const request = vi.fn(async (url: URL) => {
    const end = Number(url.searchParams.get("until"));
    expect(end - Number(url.searchParams.get("since"))).toBe(hours * 3600);
    const point = { value: 0, end_time: new Date(end * 1000).toISOString() };
    return Response.json({
      data: [
        { name: "views", period: "day", values: [point, point] },
        { name: "likes", period: "day", total_value: { value: 2 } },
      ],
    });
  });
  vi.stubGlobal("fetch", request);
  const period = await Effect.runPromise(
    threadsPeriod(account, { since, until })
  );
  expect(period.totals).toMatchObject({
    profileViews: 0,
    engagements: null,
    impressions: null,
  });
  expect(period.missing?.engagements).toBe("not_reported");
});

const item = {
  id: "456",
  owner: { id: "123" },
  media_type: "TEXT_POST",
  text: "A post",
  timestamp: "2026-03-01T00:00:00Z",
};
it("deduplicates posts across pages and measures lifetime post views separately", async () => {
  const paging = {
    next: "https://other.example/",
    cursors: { after: "opaque" },
  };
  const request = vi.fn(async (url: URL) => {
    expect(url.origin).toBe("https://graph.threads.net");
    if (url.pathname === "/v1.0/123/threads") {
      expect(url.searchParams.get("limit")).toBe(
        url.searchParams.has("after") ? "9" : "10"
      );
      return Response.json({
        data: [item],
        paging: url.searchParams.has("after") ? undefined : paging,
      });
    }
    expect(url.pathname).toBe("/v1.0/456/insights");
    return Response.json({
      data: ["views", "likes", "replies", "reposts", "quotes"].map(
        (name, i) => ({ name, period: "lifetime", values: [{ value: i }] })
      ),
    });
  });
  vi.stubGlobal("fetch", request);
  expect(await Effect.runPromise(recentMetaMedia(account, 50))).toMatchObject([
    {
      id: "456",
      caption: "A post",
      impressions: 0,
      engagements: 10,
      reach: null,
    },
  ]);
  expect(request).toHaveBeenCalledTimes(3);
});

it("refuses another profile's media before accessing its metrics", async () => {
  const request = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({ data: [{ ...item, owner: { id: "987" } }] })
    );
  vi.stubGlobal("fetch", request);
  expect(
    await Effect.runPromise(Effect.result(recentMetaMedia(account, 50)))
  ).toMatchObject({ failure: { retryable: false } });
  expect(request).toHaveBeenCalledTimes(1);
});

it("rejects conflicting samples instead of counting a correction twice", async () => {
  const sample = { value: 1, end_time: "2026-03-02T08:00:00+0000" };
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValueOnce(
      Response.json({
        data: [
          {
            name: "views",
            period: "day",
            values: [sample, { ...sample, value: 2 }],
          },
        ],
      })
    )
  );
  expect(
    await Effect.runPromise(
      Effect.result(
        threadsPeriod(account, { since: "2026-03-01", until: "2026-03-02" })
      )
    )
  ).toMatchObject({ failure: { retryable: false } });
});
