import { Effect, Layer } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ConnectionStore } from "../../services/connection-store";
import type { PublishContext } from "../../types";
import { youtubePublisher } from "./publish";
import { youtubeRules } from "./rules";
import { verifyPrivateYouTubeVideo } from "./verification";

const channelResponse = () => Response.json({ items: [{ id: "channel" }] });
const videoResponse = (id: string) =>
  Response.json({ id, snippet: { channelId: "channel" } });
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
          : String(url).includes("/youtube/v3/channels?")
            ? channelResponse()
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
          : String(url).includes("/youtube/v3/channels?")
            ? channelResponse()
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
                : videoResponse("complete")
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
        if (String(url).includes("/youtube/v3/channels?")) {
          return channelResponse();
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
            : videoResponse("confirmed");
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
        : String(url).includes("/youtube/v3/channels?")
          ? channelResponse()
          : String(url).includes("media.test")
            ? new Response("v", {
                status: 206,
                headers: { "content-range": "bytes 0-0/5" },
              })
            : videoResponse("already-published")
    );
    vi.stubGlobal("fetch", fetcher);
    expect((await run(ctx)).platformPostId).toBe("already-published");
    expect(fetcher).toHaveBeenCalledTimes(4);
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
          : String(url).includes("/youtube/v3/channels?")
            ? channelResponse()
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
    .mockResolvedValueOnce(channelResponse())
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
  expect(fetcher).toHaveBeenCalledTimes(4);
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

it.each([
  true,
  false,
  undefined,
])("sends authored metadata, visibility and paid placement %s without adding Shorts or a category", async (paid) => {
  const ctx = context();
  ctx.content.providerSettings = {
    type: "YOUTUBE",
    socialProviderId: "youtube",
    settings: {
      privacy: "UNLISTED",
      madeForKids: true,
      containsSyntheticMedia: true,
      hasPaidProductPlacement: paid,
    },
  };
  ctx.content.content[0].tags = ["two words", "tag"];
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ access_token: "access" }))
    .mockResolvedValueOnce(channelResponse())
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
    .mockResolvedValueOnce(videoResponse("confirmed"));
  vi.stubGlobal("fetch", fetcher);
  const result = await run(ctx);
  const parts = new URL(fetcher.mock.calls[3][0]).searchParams
    .get("part")
    ?.split(",");
  expect(parts?.includes("paidProductPlacementDetails")).toBe(
    paid !== undefined
  );
  expect(JSON.parse(fetcher.mock.calls[3][1].body)).toEqual({
    ...(paid === undefined
      ? {}
      : { paidProductPlacementDetails: { hasPaidProductPlacement: paid } }),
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

it.each([
  {},
  { youtubeUploadUrl: "https://www.googleapis.com/upload/session" },
])("rejects the wrong refreshed channel before reading media or uploading %j", async (state) => {
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ access_token: "access" }))
    .mockResolvedValueOnce(Response.json({ items: [{ id: "wrong" }] }))
    .mockRejectedValue(new Error("unexpected request"));
  vi.stubGlobal("fetch", fetcher);
  await expect(run(context(state))).rejects.toMatchObject({
    code:
      "youtubeUploadUrl" in state ? "AMBIGUOUS_PUBLISH" : "PROFILE_NOT_FOUND",
    retryable: false,
  });
  expect(fetcher).toHaveBeenCalledTimes(2);
  const channel = new URL(String(fetcher.mock.calls[1][0]));
  expect(channel.pathname).toBe("/youtube/v3/channels");
  expect(channel.searchParams.get("mine")).toBe("true");
  expect(channel.searchParams.has("access_token")).toBe(false);
  expect(fetcher.mock.calls[1][1].redirect).toBe("manual");
});

const binding = {
  postId: "post",
  connectionId: "youtube",
  channelId: "channel",
};
const session = "https://www.googleapis.com/upload/session";

it.each([
  { youtubeBinding: { ...binding, postId: "other" }, youtubeVideoId: "saved" },
  {
    youtubeBinding: { ...binding, channelId: "other" },
    youtubeUploadUrl: session,
  },
  {
    youtubeBinding: { ...binding, connectionId: "other" },
    youtubeVideoId: "saved",
  },
  { youtubeBinding: binding },
  ...[0, -1, "5", 1.5, 2 ** 31 + 1].map((youtubeUploadSize) => ({
    youtubeBinding: binding,
    youtubeUploadUrl: session,
    youtubeUploadSize,
  })),
  { youtubeUploadUrl: session, youtubeUploadSize: 5 },
  {
    youtubeUploadUrl: session,
    youtubeUploadSize: 5,
    youtubeBinding: binding,
    youtubeUploadEtag: 'W/"weak"',
  },
  {
    youtubeUploadUrl: session,
    youtubeBinding: binding,
    youtubeUploadEtag: '"original"',
  },
  { youtubeVideoId: "saved", youtubeUploadSize: 5, youtubeBinding: binding },
  { youtubeThumbnailComplete: true },
  { youtubeThumbnailError: "lost cover" },
  { youtubeVideoId: "saved", youtubeUploadUrl: session },
])("rejects an unrelated or incomplete YouTube checkpoint %j", async (state) => {
  const fetcher = vi.fn().mockRejectedValue(new Error("unexpected request"));
  vi.stubGlobal("fetch", fetcher);
  await expect(run(context(state))).rejects.toMatchObject({
    code: "AMBIGUOUS_PUBLISH",
    retryable: false,
  });
  expect(fetcher).not.toHaveBeenCalled();
});

it.each([
  { id: "foreign", snippet: { channelId: "different" } },
  { id: "missing" },
])("refuses to confirm a video without the selected channel %j", async (receipt) => {
  const ctx = context({ youtubeUploadUrl: session, youtubeBinding: binding });
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ access_token: "access" }))
    .mockResolvedValueOnce(channelResponse())
    .mockResolvedValueOnce(
      new Response("v", {
        status: 206,
        headers: { "content-range": "bytes 0-0/5" },
      })
    )
    .mockResolvedValueOnce(Response.json(receipt));
  vi.stubGlobal("fetch", fetcher);
  await expect(run(ctx)).rejects.toMatchObject({
    code: "AMBIGUOUS_PUBLISH",
    retryable: false,
  });
  expect(ctx.persistProviderState).not.toHaveBeenCalled();
  expect(fetcher).toHaveBeenCalledTimes(4);
});

it("replays only the unfinished thumbnail after the video receipt is durable", async () => {
  const ctx = context({ youtubeBinding: binding, youtubeUploadUrl: session });
  const cover = "https://media.test/thumb.jpg";
  ctx.content.content[0].media[0].thumbnailBucketUrl = cover;
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ access_token: "access" }))
    .mockResolvedValueOnce(channelResponse())
    .mockResolvedValueOnce(
      new Response("v", {
        status: 206,
        headers: { "content-range": "bytes 0-0/5" },
      })
    )
    .mockResolvedValueOnce(videoResponse("saved"))
    .mockResolvedValueOnce(Response.json({ access_token: "access" }))
    .mockResolvedValueOnce(channelResponse())
    .mockResolvedValueOnce(
      new Response("x", {
        status: 206,
        headers: {
          "content-range": "bytes 0-0/3",
          "content-type": "image/jpeg",
        },
      })
    )
    .mockResolvedValueOnce(
      new Response("xyz", {
        status: 206,
        headers: { "content-range": "bytes 0-2/3" },
      })
    )
    .mockResolvedValueOnce(Response.json({}))
    .mockRejectedValue(new Error("unexpected request"));
  vi.stubGlobal("fetch", fetcher);
  const snapshots: Record<string, unknown>[] = [];
  ctx.persistProviderState = async (state) => {
    snapshots.push(structuredClone(state));
    if (snapshots.length === 1) {
      throw new Error("worker interrupted after commit");
    }
  };
  await expect(run(ctx)).rejects.toMatchObject({ code: "NETWORK_ERROR" });
  expect(snapshots[0]).toEqual({
    youtubeBinding: binding,
    youtubeVideoId: "saved",
    youtubeThumbnailComplete: false,
  });
  ctx.providerState = snapshots[0];
  expect((await run(ctx)).platformPostId).toBe("saved");
  expect(snapshots[1]).toEqual({
    ...snapshots[0],
    youtubeThumbnailComplete: true,
  });
  ctx.providerState = snapshots[1];
  expect((await run(ctx)).platformPostId).toBe("saved");
  expect(fetcher).toHaveBeenCalledTimes(9);
  expect(fetcher.mock.calls[3][0]).toBe(session);
  expect(fetcher.mock.calls[6][0]).toBe(cover);
  expect(fetcher.mock.calls[8][0]).toBe(
    "https://www.googleapis.com/upload/youtube/v3/thumbnails/set?videoId=saved"
  );
});

it("preserves the original video and skips thumbnail I/O after a channel change", async () => {
  const ctx = context({ youtubeVideoId: "saved", youtubeBinding: binding });
  ctx.content.content[0].media[0].thumbnailBucketUrl =
    "https://media.test/thumb.jpg";
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ access_token: "access" }))
    .mockResolvedValueOnce(Response.json({ items: [{ id: "other" }] }));
  vi.stubGlobal("fetch", fetcher);
  expect((await run(ctx)).platformPostId).toBe("saved");
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(ctx.persistProviderState).toHaveBeenCalledWith({
    youtubeVideoId: "saved",
    youtubeBinding: binding,
    youtubeThumbnailComplete: true,
    youtubeThumbnailError: expect.any(String),
  });
});

it.each([
  403, 429, 503,
])("classifies a failed channel check without returning response details (%i)", async (status) => {
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ access_token: "credential" }))
    .mockResolvedValueOnce(new Response("private error", { status }));
  vi.stubGlobal("fetch", fetcher);
  await expect(run(context())).rejects.toMatchObject({
    code: status === 429 ? "RATE_LIMITED" : "API_ERROR",
    retryable: status !== 403,
    message: "YouTube API error (" + status + ")",
  });
  expect(fetcher).toHaveBeenCalledTimes(2);
});

it.each([
  true,
  false,
])("checks category assignment before creating a new upload (assignable %s)", async (assignable) => {
  const ctx = context();
  ctx.content.providerSettings = {
    type: "YOUTUBE",
    socialProviderId: "youtube",
    settings: {
      privacy: "PRIVATE",
      madeForKids: false,
      category: { id: "27", regionCode: "US" },
    },
  };
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ access_token: "access" }))
    .mockResolvedValueOnce(channelResponse())
    .mockResolvedValueOnce(
      Response.json({
        items: [{ id: "27", snippet: { title: "Education", assignable } }],
      })
    )
    .mockResolvedValueOnce(
      new Response("v", {
        status: 206,
        headers: { "content-range": "bytes 0-0/5", etag: '"original"' },
      })
    )
    .mockResolvedValueOnce(
      new Response(null, { headers: { location: session } })
    )
    .mockResolvedValueOnce(videoResponse("confirmed"));
  vi.stubGlobal("fetch", fetcher);
  if (!assignable) {
    await expect(run(ctx)).rejects.toMatchObject({ code: "INVALID_MEDIA" });
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(ctx.persistProviderState).not.toHaveBeenCalled();
    return;
  }
  await run(ctx);
  expect(new URL(fetcher.mock.calls[2][0]).searchParams.get("regionCode")).toBe(
    "US"
  );
  expect(JSON.parse(fetcher.mock.calls[4][1].body)).toMatchObject({
    snippet: { categoryId: "27" },
    status: { privacyStatus: "private" },
  });
  expect(ctx.persistProviderState).toHaveBeenNthCalledWith(1, {
    youtubeUploadUrl: session,
    youtubeUploadSize: 5,
    youtubeUploadEtag: '"original"',
    youtubeBinding: binding,
  });
  expect(ctx.persistProviderState).toHaveBeenNthCalledWith(2, {
    youtubeVideoId: "confirmed",
    youtubeBinding: binding,
    youtubeThumbnailComplete: true,
  });
});

describe("YouTube session recovery with a durable upload size", () => {
  const saved = {
    youtubeBinding: binding,
    youtubeUploadUrl: session,
    youtubeUploadSize: 5,
  };
  const mockSession = (response: Response) => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ access_token: "access" }))
      .mockResolvedValueOnce(channelResponse())
      .mockResolvedValueOnce(response)
      .mockRejectedValue(new Error("media no longer available"));
    vi.stubGlobal("fetch", fetcher);
    return fetcher;
  };
  it("recovers the receipt when the source URL has expired", async () => {
    const ctx = context({ ...saved, youtubeUploadEtag: '"original"' });
    const fetcher = mockSession(videoResponse("recovered"));
    expect((await run(ctx)).platformPostId).toBe("recovered");
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(fetcher.mock.calls[2][0]).toBe(session);
    expect(fetcher.mock.calls[2][1].headers["content-range"]).toBe("bytes */5");
    expect(ctx.persistProviderState).toHaveBeenCalledWith({
      youtubeVideoId: "recovered",
      youtubeThumbnailComplete: true,
      youtubeBinding: binding,
    });
  });
  it("checks the original size and sends only the remaining bytes", async () => {
    const fetcher = mockSession(
      new Response(null, { status: 308, headers: { range: "bytes=0-1" } })
    );
    fetcher
      .mockResolvedValueOnce(
        new Response("v", {
          status: 206,
          headers: {
            "content-range": "bytes 0-0/5",
            "content-type": "video/mp4",
          },
        })
      )
      .mockResolvedValueOnce(
        new Response("deo", {
          status: 206,
          headers: { "content-range": "bytes 2-4/5" },
        })
      )
      .mockResolvedValueOnce(videoResponse("done"));
    expect((await run(context(saved))).platformPostId).toBe("done");
    expect(fetcher.mock.calls[2][0]).toBe(session);
    expect(fetcher.mock.calls[5]).toMatchObject([
      session,
      {
        method: "PUT",
        headers: {
          "content-range": "bytes 2-4/5",
          "content-type": "video/mp4",
        },
      },
    ]);
    expect(fetcher).toHaveBeenCalledTimes(6);
  });
  it.each([
    ["bytes 2-4/9", '"original"'],
    ["bytes 2-4/5", '"replacement"'],
    ["bytes 2-4/5", undefined],
  ])("stops before uploading a changed chunk (%s, %s)", async (range, etag) => {
    const fetcher = mockSession(
      new Response(null, { status: 308, headers: { range: "bytes=0-1" } })
    );
    fetcher
      .mockResolvedValueOnce(
        new Response("v", {
          status: 206,
          headers: { "content-range": "bytes 0-0/5", etag: '"original"' },
        })
      )
      .mockResolvedValueOnce(
        new Response("deo", {
          status: 206,
          headers: { "content-range": range!, ...(etag ? { etag } : {}) },
        })
      )
      .mockResolvedValueOnce(videoResponse("wrong"));
    await expect(run(context(saved))).rejects.toMatchObject({
      code: "INVALID_MEDIA",
      retryable: false,
    });
    expect(fetcher).toHaveBeenCalledTimes(5);
  });
  it("rejects a same-size replacement after an interrupted upload", async () => {
    const fetcher = mockSession(
      new Response(null, { status: 308, headers: { range: "bytes=0-1" } })
    );
    fetcher.mockResolvedValueOnce(
      new Response("v", {
        status: 206,
        headers: { "content-range": "bytes 0-0/5", etag: '"replacement"' },
      })
    );
    await expect(
      run(context({ ...saved, youtubeUploadEtag: '"original"' }))
    ).rejects.toMatchObject({ code: "INVALID_MEDIA" });
    expect(fetcher).toHaveBeenCalledTimes(4);
  });
  it("does not append bytes from a changed video", async () => {
    const fetcher = mockSession(
      new Response(null, { status: 308, headers: { range: "bytes=0-1" } })
    );
    fetcher.mockResolvedValueOnce(
      new Response("v", {
        status: 206,
        headers: { "content-range": "bytes 0-0/9" },
      })
    );
    const ctx = context(saved);
    await expect(run(ctx)).rejects.toMatchObject({
      code: "INVALID_MEDIA",
      retryable: false,
    });
    expect(fetcher).toHaveBeenCalledTimes(4);
    expect(ctx.persistProviderState).not.toHaveBeenCalled();
  });
  it.each([
    "120",
    new Date(Date.now() + 180_000).toUTCString(),
  ])("defers a partial upload until Retry-After %s", async (delay) => {
    const fetcher = mockSession(
      new Response(null, {
        status: 308,
        headers: { "retry-after": delay, range: "bytes=0-1" },
      })
    );
    const start = Date.now();
    const failure = await run(context(saved)).catch((error) => error);
    expect(failure).toMatchObject({
      code: "PUBLISH_CONTINUATION",
      retryable: true,
    });
    expect(failure.resumeAt).toBeGreaterThanOrEqual(
      delay === "120" ? start + 120_000 : Date.parse(delay)
    );
    expect(fetcher).toHaveBeenCalledTimes(3);
  });
  it("clears the saved size together with an expired session", async () => {
    const ctx = context({ ...saved, other: "keep" });
    mockSession(new Response(null, { status: 404 }));
    await expect(run(ctx)).rejects.toMatchObject({ code: "API_ERROR" });
    expect(ctx.persistProviderState).toHaveBeenCalledWith({ other: "keep" });
  });
});

describe("private YouTube receipt verification", () => {
  it.each([
    "processed",
    "uploaded",
    "rejected",
    "wrong channel",
    "public",
    "wrong tags",
    "missing thumbnail",
    "revoked",
  ])("checks %s without uploading", async (scenario) => {
    const input = context().content;
    input.providerSettings = {
      type: "YOUTUBE",
      socialProviderId: "youtube",
      settings: { privacy: "PRIVATE", madeForKids: false },
    };
    const media = input.content[0]?.media[0];
    if (!media) {
      throw new Error("missing fixture");
    }
    media.thumbnailBucketUrl = "https://media.test/cover.jpg";
    const fetchVideo = vi.fn().mockResolvedValue(
      scenario === "revoked"
        ? new Response(null, { status: 403 })
        : Response.json({
            items: [
              {
                id: "saved",
                snippet: {
                  channelId: scenario === "wrong channel" ? "other" : "channel",
                  title: "Title",
                  description: "Caption",
                  tags: scenario === "wrong tags" ? ["other"] : [],
                },
                status: {
                  uploadStatus: ["uploaded", "rejected"].includes(scenario)
                    ? scenario
                    : "processed",
                  privacyStatus: scenario === "public" ? "public" : "private",
                  selfDeclaredMadeForKids: false,
                },
                contentDetails: {
                  hasCustomThumbnail: scenario !== "missing thumbnail",
                },
              },
            ],
          })
    );
    vi.stubGlobal("fetch", fetchVideo);
    const check = verifyPrivateYouTubeVideo(
      "access",
      "channel",
      "saved",
      input
    );
    if (scenario === "processed") {
      await expect(check).resolves.toBeUndefined();
    } else if (scenario === "uploaded") {
      await expect(check).rejects.toThrow("same run ID");
    } else {
      await expect(check).rejects.toBeDefined();
    }
    expect(fetchVideo).toHaveBeenCalledTimes(1);
    const url = new URL(fetchVideo.mock.calls[0]?.[0]);
    expect(url.pathname).toBe("/youtube/v3/videos");
    expect(url.searchParams.get("id")).toBe("saved");
  });
});

describe("YouTube delivery rules", () => {
  const video = {
    mediaType: "VIDEO" as const,
    url: "https://example.test/clip.mp4",
  };
  it("uses the same Unicode description limit as saved revisions", () => {
    const text = "🚀".repeat(5000);
    expect(youtubeRules.validate({ text, media: [video] }).valid).toBe(true);
    for (const invalid of [text + "x", "<draft>"]) {
      expect(
        youtubeRules.validate({ text: invalid, media: [video] }).valid
      ).toBe(false);
    }
  });
  it("rejects a partial selection and whitespace-only sources", () => {
    for (const media of [
      [
        video,
        { mediaType: "DOCUMENT" as const, url: "https://example.test/x.pdf" },
      ],
      [video, { mediaType: "IMAGE" as const }],
      [{ ...video, url: " " }],
    ]) {
      expect(youtubeRules.validate({ text: "", media }).valid).toBe(false);
    }
  });
});
