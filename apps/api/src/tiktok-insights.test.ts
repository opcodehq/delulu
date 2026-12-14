import { Effect } from "effect";
import { afterEach, expect, it, vi } from "vitest";
import { tiktokPeriod } from "./tiktok-insights";

const account = { profileId: "creator", accessToken: "fixture" };
const range = { since: "2026-05-01", until: "2026-05-03" };
const video = {
  id: "123",
  create_time: Date.parse("2026-05-02T12:00:00Z") / 1000,
  view_count: 12,
  like_count: 0,
  share_count: 1,
  comment_count: 3,
  share_url: "https://www.tiktok.com/@creator/video/123?extra=1",
};
const success = (data: unknown) =>
  Response.json({ data, error: { code: "ok" } });
function mock(...pages: unknown[]) {
  const request = vi
    .fn()
    .mockResolvedValueOnce(success({ user: { open_id: account.profileId } }));
  for (const page of pages) {
    request.mockResolvedValueOnce(success(page));
  }
  vi.stubGlobal("fetch", request);
  return request;
}
afterEach(() => vi.unstubAllGlobals());
it("deduplicates overlapping video pages, strips tracking and stops at the lower date bound", async () => {
  const cursor = video.create_time * 1000;
  const request = mock(
    { videos: [video], has_more: true, cursor },
    {
      videos: [video, { ...video, id: "456", create_time: 1 }],
      has_more: true,
      cursor: 1,
    }
  );
  const { period, media } = await Effect.runPromise(
    tiktokPeriod(account, range)
  );
  expect(period.totals).toMatchObject({ impressions: 12, engagements: 4 });
  expect(period.points[0]).toMatchObject({ impressions: 0, engagements: 0 });
  expect(media).toMatchObject([
    { id: "123", permalink: "https://www.tiktok.com/@creator/video/123" },
  ]);
  expect(JSON.parse(request.mock.calls[2]?.[1].body).cursor).toBe(cursor);
  expect(request).toHaveBeenCalledTimes(3);
});
it("uses the most recent counters for a repeated TikTok video without adding it twice", async () => {
  mock(
    { videos: [video], cursor: video.create_time * 1000, has_more: true },
    {
      videos: [{ ...video, view_count: 0, comment_count: 0, share_count: 0 }],
      has_more: false,
    }
  );
  const { period, media } = await Effect.runPromise(
    tiktokPeriod(account, range)
  );
  expect(media).toMatchObject([
    { id: video.id, impressions: 0, engagements: 0 },
  ]);
  expect(period.totals).toMatchObject({ impressions: 0, engagements: 0 });
});
it.each([
  1,
  video.create_time - 1,
])("rejects a TikTok video that moved to another publication time on a later page %s", async (create_time) => {
  mock(
    { videos: [video], cursor: video.create_time * 1000, has_more: true },
    { videos: [{ ...video, create_time }], has_more: false }
  );
  expect(
    await Effect.runPromise(Effect.result(tiktokPeriod(account, range)))
  ).toMatchObject({ failure: { retryable: false } });
});

it("does not count a partially traversed publication day as complete", async () => {
  const request = mock(
    ...Array.from({ length: 5 }, (_, index) => ({
      videos: [],
      has_more: true,
      cursor: Date.parse("2026-05-01T12:00:00Z") - index,
    }))
  );
  const { period } = await Effect.runPromise(tiktokPeriod(account, range));
  expect(period.points).toMatchObject([
    { impressions: null },
    { impressions: 0 },
  ]);
  expect(period.totals.impressions).toBeNull();
  expect(request).toHaveBeenCalledTimes(6);
});
it("keeps absent counters separate from measured zeros and omits foreign links", async () => {
  mock({
    videos: [
      {
        ...video,
        like_count: undefined,
        view_count: 0,
        share_url: "https://other.example/video/123",
      },
    ],
    has_more: false,
  });
  const { period, media } = await Effect.runPromise(
    tiktokPeriod(account, range)
  );
  expect(period.totals).toMatchObject({ impressions: 0, engagements: null });
  expect(media[0]?.permalink).toBeNull();
});
it("rejects a stalled cursor", async () => {
  mock({ videos: [video], cursor: Date.parse(range.until), has_more: true });
  await expect(
    Effect.runPromise(tiktokPeriod(account, range))
  ).rejects.toThrow();
});
it("rejects a mismatched creator before retrieving any video", async () => {
  const request = mock();
  await expect(
    Effect.runPromise(tiktokPeriod({ ...account, profileId: "other" }, range))
  ).rejects.toThrow();
  expect(request).toHaveBeenCalledTimes(1);
});
it("recognizes provider throttling even when the HTTP response succeeds", async () => {
  mock().mockResolvedValueOnce(
    Response.json({ error: { code: "rate_limit_exceeded" } })
  );
  expect(
    await Effect.runPromise(Effect.result(tiktokPeriod(account, range)))
  ).toMatchObject({ failure: { retryable: true } });
});
