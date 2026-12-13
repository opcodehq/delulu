import { Effect } from "effect";
import { afterEach, expect, it, vi } from "vitest";
import { farcasterPeriod } from "./farcaster-insights";

const signerUuid = "d3c3f650-5555-4444-8888-123456789012";
const connection = {
  profileId: "42",
  accessToken: JSON.stringify({ apiKey: "secret-test", signerUuid }),
};
const cast = {
  hash: "0x" + "a".repeat(40),
  author: { fid: 42 },
  text: "News",
  reactions: { likes_count: 0, recasts_count: 0 },
  replies: { count: 0 },
};
const other = "0x" + "b".repeat(40);
const run = (hashes = [cast.hash]) =>
  Effect.runPromise(
    farcasterPeriod(connection, {
      workspaceId: "w",
      connectionId: "c",
      revision: "1",
      since: "2026-01-01",
      until: "2026-01-03",
      deliveries: hashes.map((id) => ({
        id,
        publishedAt: "2026-01-02T00:00:00Z",
      })),
    })
  );
const mock = (casts: unknown[], fid = 42) => {
  const request = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({ signer_uuid: signerUuid, status: "approved", fid })
    )
    .mockResolvedValueOnce(Response.json({ result: { casts } }));
  vi.stubGlobal("fetch", request);
  return request;
};
afterEach(() => vi.unstubAllGlobals());

it("uses one batch, preserves zero and links case-normalized hashes to the delivered ID", async () => {
  const request = mock([{ ...cast, hash: other }, cast]);
  const original = "0x" + "A".repeat(40);
  const report = await run([original, other]);
  expect(report.period.totals.engagements).toBe(0);
  expect(report.media[1]).toMatchObject({
    id: original,
    engagements: 0,
    permalink: "https://farcaster.xyz/~/conversations/" + original,
  });
  expect(request).toHaveBeenCalledTimes(2);
  const [url, options] = request.mock.calls[1];
  expect(new URL(url).searchParams.get("casts")).toBe(cast.hash + "," + other);
  expect(options.headers).toEqual({ "x-api-key": "secret-test" });
  expect(JSON.stringify(report)).not.toContain("secret-test");
});

it("does not convert absent casts or omitted counters into measured zero", async () => {
  for (const casts of [
    [],
    [{ ...cast, replies: undefined }],
    [{ ...cast, reactions: { likes_count: 1 } }],
  ]) {
    mock(casts);
    const report = await run();
    expect(report.period.totals.engagements).toBeNull();
    expect(report.period.missing?.engagements).toBe("incomplete_period");
  }
});

it.each([
  { casts: [cast, cast] },
  { casts: [{ ...cast, hash: other }] },
  { casts: [{ ...cast, author: { fid: 43 } }] },
  { casts: [{ ...cast, replies: { count: -1 } }] },
])("rejects untrusted casts and counts %#", async ({ casts }) => {
  mock(casts);
  await expect(run()).rejects.toMatchObject({ retryable: false });
});

it("skips empty reports and stops before lookup for an invalid receipt or different signer", async () => {
  const request = mock([cast], 43);
  expect((await run([])).period.totals.engagements).toBeNull();
  await expect(run(["bad"])).rejects.toMatchObject({ retryable: false });
  await expect(run([cast.hash, cast.hash])).rejects.toMatchObject({
    retryable: false,
  });
  expect(request).not.toHaveBeenCalled();
  await expect(run()).rejects.toMatchObject({ retryable: false });
  expect(request).toHaveBeenCalledTimes(1);
});
