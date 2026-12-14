import { Effect } from "effect";
import { afterEach, expect, it, vi } from "vitest";
import { xPeriod } from "./x-insights";

const account = { profileId: "42", accessToken: "fixture" };
const range = { since: "2026-02-28", until: "2026-03-02" };
const first = "2026-02-28T00:00:00Z";
const second = "2026-03-01T00:00:00Z";
const original = {
  id: "123",
  author_id: "42",
  created_at: first,
  text: "Original",
};
const later = { ...original, id: "124", created_at: "2026-03-01T11:00:00Z" };
const sample = {
  timestamp: first,
  metrics: { impressions: 2, engagements: 1 },
};
const row = { id: "123", timestamped_metrics: [sample] };
const mock = (posts: unknown[], data: unknown[]) => {
  const request = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ data: { id: "42" } }))
    .mockResolvedValueOnce(
      Response.json({ data: posts, meta: { result_count: posts.length } })
    )
    .mockResolvedValueOnce(Response.json({ data }));
  vi.stubGlobal("fetch", request);
  return request;
};
afterEach(() => vi.unstubAllGlobals());
it("uses a single batched report and counts only days after publication", async () => {
  const request = mock(
    [original, later],
    [
      {
        id: "124",
        timestamped_metrics: [
          { timestamp: second, metrics: { impressions: 3, engagements: 0 } },
        ],
      },
      {
        id: "123",
        timestamped_metrics: [sample, { ...sample, timestamp: second }],
      },
    ]
  );
  const { period, media } = await Effect.runPromise(xPeriod(account, range));
  expect(period.totals).toMatchObject({ impressions: 7, engagements: 2 });
  expect(media).toMatchObject([
    { id: "123", impressions: 4 },
    { id: "124", impressions: 3, engagements: 0 },
  ]);
  const url = request.mock.calls[2]?.[0] as URL;
  expect(url.searchParams.get("ids")).toBe("123,124");
  expect(url.searchParams.get("start_time")).toBe(first);
  expect(url.searchParams.get("end_time")).toBe("2026-03-02T00:00:00Z");
  expect(request).toHaveBeenCalledTimes(3);
});
function paged(...responses: unknown[]) {
  const request = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ data: { id: "42" } }));
  for (const value of responses) {
    request.mockResolvedValueOnce(
      value instanceof Response ? value : Response.json(value)
    );
  }
  vi.stubGlobal("fetch", request);
  return request;
}
const page = (data: unknown[], next_token?: string) => ({
  data,
  meta: { result_count: data.length, next_token },
});

it("fills one X sample across empty and overlapping pages without counting a post twice", async () => {
  const request = paged(
    page([later], "next1"),
    page([], "next2"),
    page([later, original]),
    {
      data: [
        {
          id: later.id,
          timestamped_metrics: [{ ...sample, timestamp: second }],
        },
        {
          ...row,
          timestamped_metrics: [sample, { ...sample, timestamp: second }],
        },
      ],
    }
  );
  const report = await Effect.runPromise(xPeriod(account, range));
  expect(report.period.totals).toMatchObject({
    impressions: 6,
    engagements: 3,
  });
  expect(report.media.map((item) => item.id)).toEqual(["124", "123"]);
  expect(request).toHaveBeenCalledTimes(5);
  const pages = request.mock.calls.slice(1, 4).map(([url]) => url as URL);
  expect(pages.map((url) => url.searchParams.get("pagination_token"))).toEqual([
    null,
    "next1",
    "next2",
  ]);
  for (const url of pages) {
    expect(url.origin + url.pathname).toBe(
      "https://api.x.com/2/users/42/tweets"
    );
    expect(url.searchParams.get("post.fields")).toBe(
      "author_id,created_at,text"
    );
    expect(url.searchParams.get("end_time")).toBe("2026-03-02T00:00:00Z");
    expect(url.searchParams.get("exclude")).toBe("retweets");
  }
  expect(request.mock.calls[4]?.[0].searchParams.get("ids")).toBe("124,123");
});

it("caps the X sample even when the last page returns more than the remaining slots", async () => {
  const posts = Array.from({ length: 104 }, (_, n) => ({
    ...original,
    id: String(n + 1),
  }));
  const request = paged(
    page(posts.slice(0, 99), "last"),
    page(posts.slice(99), "unused"),
    { data: [] }
  );
  const report = await Effect.runPromise(xPeriod(account, range));
  expect(report.media).toHaveLength(100);
  expect(request.mock.calls[2]?.[0].searchParams.get("max_results")).toBe("5");
  expect(request.mock.calls[3]?.[0].searchParams.get("ids").split(",")).toEqual(
    posts.slice(0, 100).map((p) => p.id)
  );
  expect(request).toHaveBeenCalledTimes(4);
});

it.each([
  [page([later], "next1")],
  [page([{ ...original, text: "Changed" }])],
  [page([{ ...later, author_id: "99" }])],
  [page([], " ")],
  [new Response(null, { status: 403 })],
])("refuses an invalid continuation before retrieving any X counters %#", async (next) => {
  const request = paged(page([original], "next1"), next);
  expect(
    await Effect.runPromise(Effect.result(xPeriod(account, range)))
  ).toMatchObject({ failure: { retryable: false } });
  expect(request.mock.calls.map(([url]) => url.pathname)).not.toContain(
    "/2/tweets/analytics"
  );
});

it("does not report a partial X sample when the page budget runs out", async () => {
  const request = paged(
    ...Array.from({ length: 5 }, (_, n) => page([], "next" + n))
  );
  await expect(Effect.runPromise(xPeriod(account, range))).rejects.toThrow();
  expect(request).toHaveBeenCalledTimes(6);
});

it("keeps missing impressions separate from measured zero engagements", async () => {
  mock(
    [original],
    [
      {
        id: "123",
        timestamped_metrics: [
          sample,
          { timestamp: second, metrics: { impressions: null, engagements: 0 } },
        ],
      },
    ]
  );
  const { period, media } = await Effect.runPromise(xPeriod(account, range));
  expect(period.totals).toMatchObject({ impressions: null, engagements: 1 });
  expect(period.missing?.impressions).toBe("incomplete_period");
  expect(media[0]).toMatchObject({ impressions: null, engagements: 1 });
});
it("does not substitute zeros for omitted posts or empty timelines", async () => {
  const empty = mock([], []);
  const result = await Effect.runPromise(xPeriod(account, range));
  expect(result.media).toEqual([]);
  expect(result.period.totals.impressions).toBeNull();
  expect(empty).toHaveBeenCalledTimes(2);
  mock([original, later], [row]);
  const { period } = await Effect.runPromise(xPeriod(account, range));
  expect(period.points).toMatchObject([
    { impressions: 2 },
    { impressions: null },
  ]);
});
it("rejects a different bearer before requesting posts", async () => {
  const request = mock([original], [row]);
  await expect(
    Effect.runPromise(xPeriod({ ...account, profileId: "99" }, range))
  ).rejects.toThrow();
  expect(request).toHaveBeenCalledTimes(1);
});
it.each([
  {
    posts: [original],
    data: [
      {
        ...row,
        timestamped_metrics: [{ ...sample, metrics: { impressions: -1 } }],
      },
    ],
  },
  { posts: [original, original], data: [row] },
  { posts: [{ ...original, author_id: "99" }], data: [row] },
  { posts: [original], data: [row, row] },
  { posts: [original], data: [{ ...row, id: "99" }] },
  {
    posts: [original],
    data: [{ ...row, timestamped_metrics: [sample, sample] }],
  },
  {
    posts: [original],
    data: [
      {
        ...row,
        timestamped_metrics: [{ ...sample, timestamp: "2026-03-02T00:00:00Z" }],
      },
    ],
  },
])("rejects duplicate, foreign or out-of-range X data %#", async ({
  posts,
  data,
}) => {
  mock(posts, data);
  await expect(Effect.runPromise(xPeriod(account, range))).rejects.toThrow();
});
