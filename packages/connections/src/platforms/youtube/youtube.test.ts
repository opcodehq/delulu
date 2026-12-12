import { Effect, Layer } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ConnectionStore } from "../../services/connection-store";
import type { PublishContext } from "../../types";
import { youtubePublisher } from "./publish";

const Store = Layer.succeed(
  ConnectionStore,
  ConnectionStore.of({
    getSocialProviderWithDecryptedTokens: () =>
      Effect.succeed({
        _id: "youtube",
        socialType: "YOUTUBE",
        refreshToken: "refresh",
        accessToken: "access",
        profileId: "channel",
      }),
    updateSocialProvider: () => Effect.void,
  })
);
const context = (state: Record<string, unknown> = {}): PublishContext => ({
  socialProviderId: "youtube",
  providerState: state,
  persistProviderState: vi.fn(async () => undefined),
  content: {
    postId: "post",
    socialProviderId: "youtube",
    content: [
      {
        order: 0,
        name: "Video",
        title: "Title",
        text: "Caption",
        tags: [],
        media: [{ mediaType: "VIDEO", url: "https://media.test/video.mp4" }],
      },
    ],
  },
});
const run = (ctx: PublishContext) =>
  Effect.runPromise(youtubePublisher.publish(ctx).pipe(Effect.provide(Store)));
afterEach(() => vi.unstubAllGlobals());
describe("durable YouTube upload", () => {
  it.each([
    404, 410,
  ])("clears a rejected upload session (%s)", async (status) => {
    const ctx = context({
      youtubeUploadUrl: "https://www.googleapis.com/upload/session",
      other: "preserved",
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url) =>
        String(url).includes("oauth2")
          ? Response.json({ access_token: "access" })
          : String(url).includes("media.test")
            ? new Response("v", {
                status: 206,
                headers: { "content-range": "bytes 0-0/5" },
              })
            : new Response("expired", { status })
      )
    );
    await expect(run(ctx)).rejects.toMatchObject({
      retryable: false,
      code: "API_ERROR",
    });
    expect(ctx.persistProviderState).toHaveBeenCalledWith({
      other: "preserved",
    });
  });
  it.each([
    false,
    true,
  ])("re-probes fully acknowledged bytes (still finalizing: %s)", async (pending) => {
    const ctx = context({
      youtubeUploadUrl: "https://www.googleapis.com/upload/session",
    });
    let calls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url) =>
        String(url).includes("oauth2")
          ? Response.json({ access_token: "access" })
          : String(url).includes("media.test")
            ? new Response("v", {
                status: 206,
                headers: { "content-range": "bytes 0-0/5" },
              })
            : ++calls === 1 || pending
              ? new Response(null, {
                  status: 308,
                  headers: { range: "bytes=0-4" },
                })
              : Response.json({ id: "complete" })
      )
    );
    if (pending) {
      await expect(run(ctx)).rejects.toMatchObject({
        code: "PUBLISH_CONTINUATION",
      });
    } else {
      expect((await run(ctx)).platformPostId).toBe("complete");
    }
    expect(calls).toBe(2);
  });
  it("classifies rejected authorization as permanent", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("denied", { status: 403 }))
    );
    await expect(run(context())).rejects.toMatchObject({
      retryable: false,
      code: "API_ERROR",
    });
  });
  it.each([
    false,
    true,
  ])("uploads only missing bytes (final chunk returns 308: %s)", async (final308) => {
    const ctx = context({
      youtubeUploadUrl: "https://www.googleapis.com/upload/session",
    });
    const requests: RequestInit[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url, init: RequestInit) => {
        if (String(url).includes("oauth2")) {
          return Response.json({ access_token: "access" });
        }
        if (String(url).includes("media.test")) {
          const range = new Headers(init.headers).get("range");
          return range === "bytes=0-0"
            ? new Response("v", {
                status: 206,
                headers: { "content-range": "bytes 0-0/5" },
              })
            : new Response("deo", {
                status: 206,
                headers: { "content-range": "bytes 2-4/5" },
              });
        }
        requests.push(init);
        return requests.length === 1
          ? new Response(null, { status: 308, headers: { range: "bytes=0-1" } })
          : final308 && requests.length === 2
            ? new Response(null, {
                status: 308,
                headers: { range: "bytes=0-4" },
              })
            : Response.json({ id: "confirmed" });
      })
    );
    const result = await run(ctx);
    expect(result.platformPostId).toBe("confirmed");
    expect(new Headers(requests[1].headers).get("content-range")).toBe(
      "bytes 2-4/5"
    );
    expect(ctx.persistProviderState).toHaveBeenCalledWith(
      expect.objectContaining({ youtubeVideoId: "confirmed" })
    );
  });
  it("recovers a lost final response without starting another upload", async () => {
    const ctx = context({
      youtubeUploadUrl: "https://www.googleapis.com/upload/session",
    });
    const fetcher = vi.fn(async (url) =>
      String(url).includes("oauth2")
        ? Response.json({ access_token: "access" })
        : String(url).includes("media.test")
          ? new Response("v", {
              status: 206,
              headers: { "content-range": "bytes 0-0/5" },
            })
          : Response.json({ id: "already-published" })
    );
    vi.stubGlobal("fetch", fetcher);
    expect((await run(ctx)).platformPostId).toBe("already-published");
    expect(fetcher).toHaveBeenCalledTimes(3);
  });
  it("preserves a published video when an optional thumbnail is rejected", async () => {
    const ctx = context({ youtubeVideoId: "published" });
    ctx.content.content[0].media[0].thumbnailBucketUrl =
      "https://media.test/thumb.jpg";
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url) =>
        String(url).includes("oauth2")
          ? Response.json({ access_token: "access" })
          : new Response("denied", { status: 403 })
      )
    );
    expect((await run(ctx)).platformPostId).toBe("published");
    expect(ctx.persistProviderState).toHaveBeenCalledWith(
      expect.objectContaining({ youtubeThumbnailError: expect.any(String) })
    );
  });
});

it("recovers a confirmed video without another OAuth exchange", async () => {
  const fetcher = vi.fn().mockRejectedValue(new Error("offline"));
  vi.stubGlobal("fetch", fetcher);
  const result = await run(context({ youtubeVideoId: "existing" }));
  expect(result.platformPostId).toBe("existing");
  expect(fetcher).not.toHaveBeenCalled();
});
it.each([
  "bytes=2-3",
  "bytes=0-5",
  "bytes=0-1.5",
  "nonsense",
  "bytes=0-0,2-3",
])("rejects an impossible probe range %s before sending a chunk", async (range) => {
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ access_token: "access" }))
    .mockResolvedValueOnce(
      new Response("v", {
        status: 206,
        headers: { "content-range": "bytes 0-0/5" },
      })
    )
    .mockResolvedValueOnce(
      new Response(null, { status: 308, headers: { range } })
    )
    .mockRejectedValue(new Error("unexpected"));
  vi.stubGlobal("fetch", fetcher);
  await expect(
    run(
      context({ youtubeUploadUrl: "https://www.googleapis.com/upload/session" })
    )
  ).rejects.toMatchObject({ code: "AMBIGUOUS_PUBLISH", retryable: false });
  expect(fetcher).toHaveBeenCalledTimes(3);
});
it.each([
  { youtubeUploadUrl: " " },
  { youtubeVideoId: 123 },
  { youtubeVideoId: " " },
  { youtubeUploadUrl: "https://www.googleapis.com:444/upload/session" },
])("never creates another upload with malformed progress %j", async (state) => {
  const fetcher = vi.fn().mockRejectedValue(new Error("offline"));
  vi.stubGlobal("fetch", fetcher);
  await expect(run(context(state))).rejects.toMatchObject({
    code: "AMBIGUOUS_PUBLISH",
  });
  expect(fetcher).not.toHaveBeenCalled();
});

it("sends authored metadata, visibility and disclosures without adding Shorts or a category", async () => {
  const ctx = context();
  ctx.content.providerSettings = {
    type: "YOUTUBE",
    socialProviderId: "youtube",
    settings: {
      privacy: "UNLISTED",
      madeForKids: true,
      containsSyntheticMedia: true,
    },
  };
  ctx.content.content[0].tags = ["two words", "tag"];
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ access_token: "access" }))
    .mockResolvedValueOnce(
      new Response("v", {
        status: 206,
        headers: { "content-range": "bytes 0-0/5" },
      })
    )
    .mockResolvedValueOnce(
      new Response(null, {
        headers: { location: "https://www.googleapis.com/upload/session" },
      })
    )
    .mockResolvedValueOnce(Response.json({ id: "confirmed" }));
  vi.stubGlobal("fetch", fetcher);
  const result = await run(ctx);
  expect(JSON.parse(fetcher.mock.calls[2][1].body)).toEqual({
    snippet: {
      title: "Title",
      description: "Caption",
      tags: ["two words", "tag"],
    },
    status: {
      privacyStatus: "unlisted",
      selfDeclaredMadeForKids: true,
      containsSyntheticMedia: true,
    },
  });
  expect(result.platformPostUrl).toBe(
    "https://www.youtube.com/watch?v=confirmed"
  );
});

it.each([
  "age restriction",
  "extra segment",
  "extra media",
  "invalid title",
  "overlong tags",
])("blocks %s before a new upload", async (reason) => {
  const ctx = context();
  const segment = ctx.content.content[0];
  if (reason === "age restriction") {
    ctx.content.providerSettings = {
      type: "YOUTUBE",
      socialProviderId: "youtube",
      settings: {
        privacy: "PRIVATE",
        madeForKids: false,
        ageRestriction: true,
      },
    };
  }
  if (reason === "extra segment") {
    ctx.content.content.push(segment);
  }
  if (reason === "extra media") {
    segment.media.push(segment.media[0]);
  }
  if (reason === "invalid title") {
    segment.title = "<hidden>";
  }
  if (reason === "overlong tags") {
    segment.tags = ["a".repeat(494), "two b"];
  }
  const fetcher = vi.fn().mockRejectedValue(new Error("unexpected"));
  vi.stubGlobal("fetch", fetcher);
  await expect(run(ctx)).rejects.toMatchObject({ code: "INVALID_MEDIA" });
  expect(fetcher).not.toHaveBeenCalled();
});
