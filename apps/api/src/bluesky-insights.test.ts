import { Effect } from "effect";
import { afterEach, expect, it, vi } from "vitest";
import { blueskyPeriod } from "./bluesky-insights";

const did = "did:web:journal.example";
const uri = (key: string) => `at://${did}/app.bsky.feed.post/${key}`;
const post = {
  uri: uri("one"),
  author: { did },
  record: { $type: "app.bsky.feed.post", text: "Hello" },
  likeCount: 0,
  repostCount: 0,
  replyCount: 0,
  quoteCount: 0,
};
const delivery = { id: post.uri, publishedAt: "2026-01-02T00:00:00Z" };
const run = (deliveries = [delivery]) =>
  Effect.runPromise(
    blueskyPeriod(did, {
      workspaceId: "workspace",
      connectionId: "connection",
      revision: "1",
      since: "2026-01-01",
      until: "2026-01-03",
      deliveries,
    })
  );
const mock = (posts: unknown[]) => {
  const request = vi.fn().mockResolvedValue(Response.json({ posts }));
  vi.stubGlobal("fetch", request);
  return request;
};
afterEach(() => vi.unstubAllGlobals());

it("keeps reported zero separate from a missing post or field", async () => {
  mock([post]);
  const report = await run();
  expect(report.period.totals.engagements).toBe(0);
  expect(report.media[0].engagements).toBe(0);
  expect(report.period.totals.impressions).toBeNull();
  for (const records of [[], [{ ...post, quoteCount: undefined }]]) {
    mock(records);
    const partial = await run();
    expect(partial.period.totals.engagements).toBeNull();
    expect(partial.period.points[1].engagements).toBeNull();
    expect(partial.period.missing?.engagements).toBe("incomplete_period");
  }
});

it("limits each period to one batch and marks the cutoff day incomplete", async () => {
  const deliveries = Array.from({ length: 26 }, (_, i) => ({
    ...delivery,
    id: uri(String(i)),
  }));
  const request = mock(
    deliveries
      .slice(0, 25)
      .map(({ id }) => ({ ...post, uri: id, likeCount: 1 }))
  );
  const report = await run(deliveries);
  expect(request).toHaveBeenCalledTimes(1);
  expect(new URL(request.mock.calls[0][0]).searchParams.getAll("uris")).toEqual(
    deliveries.slice(0, 25).map((d) => d.id)
  );
  expect(report.media).toHaveLength(25);
  expect(report.period.totals.engagements).toBeNull();
  expect(report.period.points[1].engagements).toBeNull();
});
it("rejects another account's receipt before making a request", async () => {
  const request = mock([]);
  await expect(
    run([{ ...delivery, id: post.uri.replace(did, "did:web:other.example") }])
  ).rejects.toMatchObject({ retryable: false });
  expect(request).not.toHaveBeenCalled();
});
it.each([
  { posts: [post, post] },
  { posts: [{ ...post, uri: uri("other") }] },
  { posts: [{ ...post, author: { did: "did:web:other.example" } }] },
  { posts: [{ ...post, likeCount: -1 }] },
])("rejects duplicate, foreign and malformed provider rows %#", async ({
  posts,
}) => {
  mock(posts);
  await expect(run()).rejects.toMatchObject({ retryable: false });
});
