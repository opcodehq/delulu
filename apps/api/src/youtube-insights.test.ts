import { Effect } from "effect";
import { afterEach, expect, it, vi } from "vitest";
import { youtubePeriod, youtubeVideos } from "./youtube-insights";

const connection = { accessToken: "test-token", profileId: "channel_a" };
const range = { since: "2026-03-07", until: "2026-03-10" };
const report = (rows: unknown[][], dimension = "day") =>
  Response.json({
    columnHeaders: [
      dimension,
      "comments",
      "views",
      "likes",
      "shares",
      ...(dimension === "day" ? ["subscribersGained"] : []),
    ].map((name) => ({ name })),
    rows,
  });
afterEach(() => vi.unstubAllGlobals());

it("uses Pacific calendar dates, keeps zero and leaves delayed days missing", async () => {
  const request = vi.fn().mockResolvedValueOnce(
    report([
      ["2026-03-07", 1, 0, 2, 3, 0],
      ["2026-03-08", 0, 9, 0, 0, 2],
    ])
  );
  vi.stubGlobal("fetch", request);
  const period = await Effect.runPromise(youtubePeriod(connection, range));
  expect(period.points).toMatchObject([
    { date: "2026-03-07", impressions: 0, engagements: 6 },
    { date: "2026-03-08", impressions: 9, followersGained: 2 },
    { date: "2026-03-09", impressions: null },
  ]);
  expect(period.totals.impressions).toBeNull();
  expect(period.missing).toMatchObject({
    impressions: "incomplete_period",
    reach: "not_reported",
  });
  const [url, init] = request.mock.calls[0];
  expect(url.origin).toBe("https://youtubeanalytics.googleapis.com");
  expect(Object.fromEntries(url.searchParams)).toMatchObject({
    ids: "channel==channel_a",
    startDate: range.since,
    endDate: "2026-03-09",
    dimensions: "day",
  });
  expect(url.href).not.toContain("test-token");
  expect(init).toMatchObject({
    redirect: "manual",
    headers: { Authorization: "Bearer test-token" },
  });
});

it("counts a complete day once even when the provider repeats a row", async () => {
  const day = ["2026-03-07", 0, 5, 1, 2, 0];
  vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(report([day, day])));
  const period = await Effect.runPromise(
    youtubePeriod(connection, { ...range, until: "2026-03-08" })
  );
  expect(period.totals).toEqual({
    impressions: 5,
    engagements: 3,
    followersGained: 0,
    profileViews: null,
    reach: null,
  });
});

it.each([
  401, 403, 429, 503,
])("classifies YouTube HTTP %i without exposing tokens", async (status) => {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValueOnce(new Response("test-token", { status }))
  );
  const result = await Effect.runPromise(
    Effect.result(youtubePeriod(connection, range))
  );
  expect(result).toMatchObject({ failure: { retryable: status >= 429 } });
  expect(JSON.stringify(result)).not.toContain("test-token");
});

it("rejects conflicting totals and malformed metrics", async () => {
  const day = ["2026-03-07", 0, 5, 1, 2, 0];
  for (const row of [
    ["2026-03-07", 0, 6, 1, 2, 0],
    ["2026-03-08", null, 1, 1, 1, 0],
    ["2026-03-09", -1, 1, 1, 1, 0],
  ]) {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(report([day, row])));
    await expect(
      Effect.runPromise(youtubePeriod(connection, range))
    ).rejects.toThrow();
  }
});

it("joins unique report IDs only to videos from the connected channel", async () => {
  const row = ["one", 1, 10, 2, 3];
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(
      report([row, row, ["two", 0, 3, 4, 5], ["gone", 0, 0, 0, 0]], "video")
    )
    .mockResolvedValueOnce(
      Response.json({
        items: ["two", "one", "extra"].map((id) => ({
          id,
          snippet: {
            title: id,
            publishedAt: "2026-03-01T00:00:00Z",
            channelId: id === "two" ? "other" : "channel_a",
          },
        })),
      })
    );
  vi.stubGlobal("fetch", fetcher);
  const videos = await Effect.runPromise(
    youtubeVideos(connection, { ...range, limit: 50 })
  );
  expect(videos).toMatchObject([
    {
      id: "one",
      impressions: 10,
      reach: null,
      engagements: 6,
      permalink: "https://www.youtube.com/watch?v=one",
    },
  ]);
  expect(fetcher.mock.calls[1][0].searchParams.get("id")).toBe("one,two,gone");
});

const snippet = {
  channelId: connection.profileId,
  title: "First",
  publishedAt: "2026-03-01T00:00:00Z",
};
function rankedVideos(items: unknown[]) {
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(
      report(
        [
          ["one", 1, 20, 2, 3],
          ["two", 1, 10, 2, 3],
        ],
        "video"
      )
    )
    .mockResolvedValueOnce(Response.json({ items }));
  vi.stubGlobal("fetch", fetcher);
  return youtubeVideos(connection, { ...range, limit: 50 });
}
it("preserves the report order for tied video interactions despite reordered metadata", async () => {
  const first = { id: "one", snippet };
  const rows = await Effect.runPromise(
    rankedVideos([
      { id: "two", snippet: { ...snippet, title: "Second" } },
      first,
      first,
    ])
  );
  expect(rows.map(({ id }) => id)).toEqual(["one", "two"]);
});
it.each([
  { title: "changed" },
  { channelId: "other" },
  { publishedAt: "2026-03-02T00:00:00Z" },
])("refuses conflicting YouTube metadata for a single report ID %o", async (patch) => {
  const rows = rankedVideos([
    { id: "one", snippet },
    { id: "one", snippet: { ...snippet, ...patch } },
  ]);
  expect(await Effect.runPromise(Effect.result(rows))).toMatchObject({
    failure: { retryable: false },
  });
});
