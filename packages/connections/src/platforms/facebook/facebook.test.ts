import type { MediaType } from "@delulu/core/publishing/post";
import axios from "axios";
import { Effect, Layer } from "effect";
import { afterEach, expect, it, vi } from "vitest";
import { ConnectionStore } from "../../services/connection-store";
import { facebookPublisher } from "./publish";
import { facebookRules } from "./rules";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
const store = Layer.succeed(
  ConnectionStore,
  ConnectionStore.of({
    getSocialProviderWithDecryptedTokens: () =>
      Effect.succeed({
        _id: "facebook",
        socialType: "FACEBOOK",
        accessToken: "token",
        profileId: "page",
      }),
    updateSocialProvider: () => Effect.void,
  })
);
it("bounds reel transfer and releases its source when upload fails", async () => {
  vi.spyOn(axios, "post").mockResolvedValue({
    data: {
      video_id: "123",
      upload_url: "https://rupload.facebook.com/video-upload/v23.0/123",
    },
  });
  const timeout = vi.spyOn(AbortSignal, "timeout");
  const cancel = vi.fn();
  const source = new ReadableStream({ cancel });
  const requests: RequestInit[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url, init: RequestInit) => {
      requests.push(init);
      if (requests.length === 1) {
        return new Response(source, { headers: { "content-length": "5" } });
      }
      throw new Error("upload aborted");
    })
  );
  await expect(
    Effect.runPromise(
      facebookPublisher
        .publish({
          socialProviderId: "facebook",
          content: {
            postId: "post",
            socialProviderId: "facebook",
            content: [
              {
                order: 0,
                name: "Reel",
                text: "Caption",
                tags: [],
                media: [
                  { mediaType: "VIDEO", url: "https://media.test/video.mp4" },
                ],
              },
            ],
          },
        })
        .pipe(Effect.provide(store))
    )
  ).rejects.toBeDefined();
  expect(timeout).toHaveBeenCalledWith(300_000);
  expect(requests).toHaveLength(2);
  expect(requests[0].signal).toBeInstanceOf(AbortSignal);
  expect(requests[1].signal).toBe(requests[0].signal);
  expect(cancel).toHaveBeenCalledTimes(1);
});

const feed = (
  privacy: "PUBLIC" | "FRIENDS" | "ONLY_ME",
  media: MediaType[] = [],
  providerState?: Record<string, unknown>,
  persistProviderState?: (state: Record<string, unknown>) => Promise<void>,
  destinationLink?: string,
  isPublishActive?: (profileId: string) => Promise<boolean>
) =>
  facebookPublisher
    .publish({
      providerState,
      persistProviderState,
      isPublishActive,
      socialProviderId: "facebook",
      content: {
        postId: "post",
        socialProviderId: "facebook",
        providerSettings: {
          type: "FACEBOOK",
          socialProviderId: "facebook",
          settings: { privacy, destinationLink },
        },
        content: [{ order: 0, name: "Post", text: "Hello", tags: [], media }],
      },
    })
    .pipe(Effect.provide(store));
it.each([
  "FRIENDS",
  "ONLY_ME",
] as const)("never sends %s to the public Page endpoint", async (privacy) => {
  const post = vi
    .spyOn(axios, "post")
    .mockRejectedValue(new Error("unexpected"));
  const error = await Effect.runPromise(feed(privacy).pipe(Effect.flip));
  expect(post).not.toHaveBeenCalled();
  expect(error.retryable).toBe(false);
});
const pageOptions = {
  headers: { Authorization: "Bearer token" },
  maxRedirects: 0,
};
it("retains feed receipts after permalink errors", async () => {
  const post = vi
    .spyOn(axios, "post")
    .mockResolvedValue({ data: { id: "page_1" } });
  vi.spyOn(axios, "get").mockRejectedValue(new Error("unavailable"));
  const result = await Effect.runPromise(feed("PUBLIC"));
  expect(result.platformPostId).toBe("page_1");
  expect(post).toHaveBeenCalledTimes(1);
});
it("requires reconciliation when a feed creation has no ID", async () => {
  vi.spyOn(axios, "post").mockResolvedValue({ data: {} });
  const get = vi.spyOn(axios, "get").mockRejectedValue(new Error("unexpected"));
  const error = await Effect.runPromise(feed("PUBLIC").pipe(Effect.flip));
  expect(error.code).toBe("AMBIGUOUS_PUBLISH");
  expect(get).not.toHaveBeenCalled();
});
it("stops remaining Page photo uploads when access ends between batches", async () => {
  const media: MediaType[] = Array.from({ length: 5 }, (_, i) => ({
    mediaType: "IMAGE",
    url: "https://media.test/" + i + ".jpg",
  }));
  let count = 0;
  const post = vi
    .spyOn(axios, "post")
    .mockImplementation(async () => ({ data: { id: String(++count) } }));
  const active = vi.fn(
    async (profile: string) => profile === "page" && count === 0
  );
  const save = vi.fn(async () => undefined);
  const error = await Effect.runPromise(
    feed("PUBLIC", media, {}, save, undefined, active).pipe(Effect.flip)
  );
  expect(error.retryable).toBe(false);
  expect(post).toHaveBeenCalledTimes(4);
  expect(save).not.toHaveBeenCalled();
});

it("pairs each Page photo with its description and preserves album order", async () => {
  const media: MediaType[] = ["A red vase", "青い花瓶", "  "].map(
    (altText, index) => ({
      mediaType: "IMAGE",
      altText,
      url: "https://media.test/" + index + ".jpg",
    })
  );
  const post = vi
    .spyOn(axios, "post")
    .mockResolvedValueOnce({ data: { id: "91" } })
    .mockResolvedValueOnce({ data: { id: "92" } })
    .mockResolvedValueOnce({ data: { id: "93" } })
    .mockResolvedValueOnce({ data: { id: "page_456" } });
  vi.spyOn(axios, "get").mockRejectedValue(new Error("no link"));
  const result = await Effect.runPromise(feed("PUBLIC", media));
  expect(result.platformPostId).toBe("page_456");
  expect(post.mock.calls.slice(0, 3).map(([url, body]) => [url, body])).toEqual(
    media.map((image, index) => [
      expect.stringContaining("/page/photos"),
      {
        url: image.url,
        published: false,
        temporary: false,
        ...(index < 2 ? { alt_text_custom: image.altText } : {}),
      },
    ])
  );
  expect(post.mock.calls[3]?.[1]).toEqual({
    message: "Hello",
    published: "1",
    attached_media: [
      { media_fbid: "91" },
      { media_fbid: "92" },
      { media_fbid: "93" },
    ],
  });
});

it.each([
  "0",
  "page_91",
  "91",
  " 92 ",
])("stops before attaching an invalid or duplicate photo ID %s", async (id) => {
  const post = vi
    .spyOn(axios, "post")
    .mockResolvedValueOnce({ data: { id: "91" } })
    .mockResolvedValueOnce({ data: { id } })
    .mockRejectedValue(new Error("unexpected feed write"));
  const save = vi.fn(async () => undefined);
  await Effect.runPromise(
    feed(
      "PUBLIC",
      [
        { mediaType: "IMAGE", url: "https://media.test/1.jpg" },
        { mediaType: "IMAGE", url: "https://media.test/2.jpg" },
      ],
      {},
      save
    ).pipe(Effect.flip)
  );
  expect(post).toHaveBeenCalledTimes(2);
  expect(save).not.toHaveBeenCalled();
});

it("rejects unresolved photos before sending a text-only post", async () => {
  const post = vi
    .spyOn(axios, "post")
    .mockRejectedValue(new Error("unexpected"));
  await Effect.runPromise(
    feed("PUBLIC", [{ mediaType: "IMAGE" }]).pipe(Effect.flip)
  );
  expect(post).not.toHaveBeenCalled();
});

it.each([
  "published",
  "draft",
  "error",
  "unavailable",
])("checks Reel publication after upload for %s", async (state) => {
  const post = vi
    .spyOn(axios, "post")
    .mockResolvedValueOnce({
      data: {
        video_id: "123",
        upload_url: "https://rupload.facebook.com/video-upload/v23.0/123",
      },
    })
    .mockResolvedValueOnce({ data: { success: true } });
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(
        new Response("video", { headers: { "content-length": "5" } })
      )
      .mockResolvedValueOnce(Response.json({ success: true }))
  );
  const get = vi.spyOn(axios, "get");
  if (state === "unavailable") {
    get.mockRejectedValue(new Error("unavailable"));
  } else {
    get.mockResolvedValue({
      data: {
        id: "123",
        status: {
          video_status: "ready",
          publishing_phase: { status: "complete", publish_status: state },
        },
      },
    });
  }
  const result = await Effect.runPromise(
    feed("PUBLIC", [
      { mediaType: "VIDEO", url: "https://media.test/video.mp4" },
    ]).pipe(Effect.result)
  );
  if (state === "published") {
    expect(result).toMatchObject({
      _tag: "Success",
      success: { platformPostId: "123" },
    });
  } else {
    expect(result).toMatchObject({
      _tag: "Failure",
      failure: {
        code:
          state === "error" ? "MEDIA_PROCESSING_FAILED" : "AMBIGUOUS_PUBLISH",
        retryable: false,
      },
    });
  }
  expect(post.mock.calls[1]?.[2]).toMatchObject(pageOptions);
  expect(post.mock.calls[1]?.[1]).not.toHaveProperty("access_token");
  expect(get.mock.calls[0]?.[1]).toMatchObject(pageOptions);
  expect(get.mock.calls[0]?.[1]?.params).not.toHaveProperty("access_token");
  expect(post.mock.calls[1]?.[1]).toMatchObject({
    upload_phase: "finish",
    video_state: "PUBLISHED",
  });
  expect(post).toHaveBeenCalledTimes(2);
});

const reel: MediaType[] = [
  { mediaType: "VIDEO", url: "https://media.test/video.mp4" },
];
const checkpoint = {
  facebookReelId: "123",
  facebookPageId: "page",
  facebookPolls: 0,
};
it("checkpoints before finish and recovers a lost acknowledgement by reading only", async () => {
  let saved: Record<string, unknown> = {};
  let atFinish: Record<string, unknown> | undefined;
  const persist = async (value: Record<string, unknown>) => {
    saved = value;
  };
  const post = vi
    .spyOn(axios, "post")
    .mockResolvedValueOnce({
      data: {
        video_id: "123",
        upload_url: "https://rupload.facebook.com/video-upload/v23.0/123",
      },
    })
    .mockImplementationOnce(async () => {
      atFinish = saved;
      throw new Error("lost response");
    });
  const transfer = vi
    .fn()
    .mockResolvedValueOnce(
      new Response("video", { headers: { "content-length": "5" } })
    )
    .mockResolvedValueOnce(Response.json({ success: true }));
  vi.stubGlobal("fetch", transfer);
  const get = vi
    .spyOn(axios, "get")
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce({
      data: {
        id: "123",
        status: {
          video_status: "ready",
          publishing_phase: { publish_status: "published" },
        },
      },
    });
  for (let n = 1; n <= 2; n++) {
    const failure = await Effect.runPromise(
      feed("PUBLIC", reel, saved, persist).pipe(Effect.flip)
    );
    expect(failure.code).toBe("PUBLISH_CONTINUATION");
    expect(saved).toEqual({ ...checkpoint, facebookPolls: n });
  }
  expect(atFinish).toEqual(checkpoint);
  const receipt = await Effect.runPromise(feed("PUBLIC", reel, saved, persist));
  expect(receipt.platformPostId).toBe("123");
  expect(saved).toMatchObject({
    platform: "FACEBOOK",
    kind: "reel",
    remoteId: "123",
  });
  expect(get).toHaveBeenCalledTimes(2);
  expect(get).toHaveBeenCalledWith(
    expect.stringContaining("/123"),
    expect.anything()
  );
  expect(post).toHaveBeenCalledTimes(2);
  expect(transfer).toHaveBeenCalledTimes(2);
});
it.each([
  { ...checkpoint, facebookPageId: "other" },
  { ...checkpoint, facebookPolls: -1 },
  { ...checkpoint, facebookReelId: " " },
  { ...checkpoint, facebookPolls: 30 },
])("refuses unsafe Reel state %j", async (state) => {
  const post = vi
    .spyOn(axios, "post")
    .mockRejectedValue(new Error("unexpected"));
  const failure = await Effect.runPromise(
    feed("PUBLIC", reel, state).pipe(Effect.flip)
  );
  expect(post).not.toHaveBeenCalled();
  expect(failure.code).toBe("AMBIGUOUS_PUBLISH");
});

const link = "https://example.test/product?a=1&b=2";
it("publishes an authored link alongside the Page message", async () => {
  const post = vi
    .spyOn(axios, "post")
    .mockResolvedValue({ data: { id: "page_2" } });
  const get = vi.spyOn(axios, "get").mockResolvedValue({
    data: {
      id: "page_2",
      permalink_url:
        "https://facebook.com/page/posts/2?tracking=private#fragment",
    },
  });
  const result = await Effect.runPromise(
    feed("PUBLIC", [], undefined, undefined, link)
  );
  expect(result.platformPostId).toBe("page_2");
  expect(result.platformPostUrl).toBe("https://facebook.com/page/posts/2");
  expect(post.mock.calls[0]?.[2]).toMatchObject(pageOptions);
  expect(post.mock.calls[0]?.[1]).not.toHaveProperty("access_token");
  expect(get.mock.calls[0]?.[1]).toMatchObject(pageOptions);
  expect(get.mock.calls[0]?.[1]?.params).not.toHaveProperty("access_token");
  expect(post.mock.calls[0]?.[1]).toMatchObject({ message: "Hello", link });
});
it.each([
  "javascript:alert(1)",
  "https://user:pass@example.test",
  link,
])("rejects unsupported Page link combinations before upload %s", async (destination) => {
  const post = vi
    .spyOn(axios, "post")
    .mockRejectedValue(new Error("unexpected"));
  const media: MediaType[] =
    destination === link
      ? [{ mediaType: "IMAGE", url: "https://media.test/image.jpg" }]
      : [];
  await Effect.runPromise(
    feed("PUBLIC", media, undefined, undefined, destination).pipe(Effect.flip)
  );
  expect(post).not.toHaveBeenCalled();
});

const story = (
  media: MediaType,
  state: Record<string, unknown> = {},
  persist = vi.fn(async (_state: Record<string, unknown>) => undefined),
  text = "",
  isPublishActive?: (profileId: string) => Promise<boolean>
) =>
  facebookPublisher
    .publish({
      socialProviderId: "facebook",
      providerState: state,
      isPublishActive,
      persistProviderState: persist,
      content: {
        postId: "post",
        socialProviderId: "facebook",
        providerSettings: {
          type: "FACEBOOK",
          socialProviderId: "facebook",
          settings: { privacy: "PUBLIC", shareToStory: true },
        },
        content: [{ order: 0, name: "Post", text, tags: [], media: [media] }],
      },
    })
    .pipe(Effect.provide(store));
const photo = {
  mediaType: "IMAGE",
  url: "https://cdn.test/image.jpg",
} as const;
const clip = {
  mediaType: "VIDEO",
  url: "https://cdn.test/movie.mp4",
  durationSeconds: 60,
} as const;
it.each([
  "reel",
  "story",
])("stops %s video transfer after revocation or an incomplete source", async (kind) => {
  for (const reason of [
    "disconnected",
    "partial",
    "range",
    "encoded",
    "zero",
    "oversized",
  ]) {
    const post = vi
      .spyOn(axios, "post")
      .mockReset()
      .mockResolvedValueOnce({
        data: {
          video_id: "123",
          upload_url: "https://rupload.facebook.com/video-upload/v23.0/123",
        },
      })
      .mockRejectedValue(new Error("unexpected write"));
    const cancel = vi.fn();
    const source = new ReadableStream({ cancel });
    const transfer = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(source, {
          status: reason === "partial" ? 206 : 200,
          headers: {
            "content-length":
              reason === "zero"
                ? "0"
                : reason === "oversized"
                  ? "9007199254740992"
                  : "5",
            ...(reason === "range" ? { "content-range": "bytes 0-4/10" } : {}),
            ...(reason === "encoded" ? { "content-encoding": "gzip" } : {}),
          },
        })
      )
      .mockRejectedValue(new Error("unexpected video transfer"));
    vi.stubGlobal("fetch", transfer);
    const active = vi.fn(
      async (profileId: string) =>
        profileId === "page" &&
        !(reason === "disconnected" && transfer.mock.calls.length)
    );
    const save = vi.fn(async () => undefined);
    const publish =
      kind === "story"
        ? story(clip, {}, save, "", active)
        : feed("PUBLIC", [clip], {}, save, undefined, active);
    await Effect.runPromise(publish.pipe(Effect.flip));
    expect(transfer, reason).toHaveBeenCalledTimes(1);
    expect(cancel, reason).toHaveBeenCalledOnce();
    expect(post, reason).toHaveBeenCalledOnce();
    expect(save, reason).not.toHaveBeenCalled();
  }
});

const listedStory = {
  media_id: "123",
  media_type: "photo",
  post_id: "456",
  status: "PUBLISHED",
  url: "https://facebook.com/stories/456?tracking=private#fragment",
};
it("publishes a fresh unpublished photo as a Story only and retains the Story post ID", async () => {
  const post = vi
    .spyOn(axios, "post")
    .mockResolvedValueOnce({ data: { id: "123" } })
    .mockResolvedValueOnce({ data: { success: true, post_id: 456 } });
  const save = vi.fn(async (_state: Record<string, unknown>) => undefined);
  const get = vi
    .spyOn(axios, "get")
    .mockResolvedValueOnce({ data: { data: [listedStory] } });
  const result = await Effect.runPromise(story(photo, {}, save));
  expect(result.platformPostUrl).toBe("https://facebook.com/stories/456");
  expect(save.mock.calls[1]?.[0]).toEqual({
    platform: "FACEBOOK",
    profileId: "page",
    connectionId: "facebook",
    postId: "post",
    kind: "story",
    remoteId: "456",
  });
  expect(save.mock.invocationCallOrder[1]).toBeLessThan(
    get.mock.invocationCallOrder[0]
  );
  expect(get).toHaveBeenCalledTimes(1);
  expect(result.platformPostId).toBe("456");
  expect(
    post.mock.calls.map(([url]) => new URL(url).pathname.split("/").at(-1))
  ).toEqual(["photos", "photo_stories"]);
  expect(post.mock.calls[0][1]).toMatchObject({
    published: false,
    url: photo.url,
  });
  expect(post.mock.calls[1][1]).toEqual({ photo_id: "123" });
  expect(save.mock.invocationCallOrder[0]).toBeLessThan(
    post.mock.invocationCallOrder[1]
  );
  expect(save.mock.calls[0][0]).toEqual({
    facebookPageId: "page",
    facebookStoryMediaId: "123",
    facebookStoryType: "photo",
    facebookPolls: 0,
  });
});
it.each([
  ["unavailable listing", undefined],
  ["delayed visibility", []],
  ["another post", [{ ...listedStory, post_id: "999" }]],
  ["duplicate matches", [listedStory, listedStory]],
  [
    "unrelated host",
    [{ ...listedStory, url: "https://example.org/stories/456" }],
  ],
  [
    "non-story path",
    [{ ...listedStory, url: "https://facebook.com/stories/redirect" }],
  ],
] as const)("keeps a confirmed Story without a link on %s", async (_, rows) => {
  const post = vi
    .spyOn(axios, "post")
    .mockResolvedValueOnce({ data: { id: "123" } })
    .mockResolvedValueOnce({ data: { success: true, post_id: 456 } });
  const get = vi.spyOn(axios, "get");
  if (rows) {
    get.mockResolvedValueOnce({ data: { data: rows } });
  } else {
    get.mockRejectedValueOnce(new Error("timeout"));
  }
  expect(await Effect.runPromise(story(photo))).toMatchObject({
    platformPostId: "456",
    platformPostUrl: "",
  });
  expect(post).toHaveBeenCalledTimes(2);
  expect(get).toHaveBeenCalledTimes(1);
});
it("resumes a lost video Story receipt by matching its exact media on the original Page", async () => {
  const post = vi
    .spyOn(axios, "post")
    .mockResolvedValueOnce({
      data: {
        video_id: "123",
        upload_url: "https://rupload.facebook.com/video-upload/v23.0/123",
      },
    })
    .mockRejectedValueOnce(new Error("lost"));
  const get = vi.spyOn(axios, "get").mockResolvedValue({
    data: {
      data: [
        {
          post_id: "66",
          media_id: "123",
          media_type: "photo",
          status: "PUBLISHED",
        },
        {
          post_id: "77",
          media_id: "123",
          media_type: "video",
          status: "PUBLISHED",
          url: "https://facebook.com/stories/77",
        },
      ],
    },
  });
  const transfer = vi
    .fn()
    .mockResolvedValueOnce(
      new Response("video", { headers: { "content-length": "5" } })
    )
    .mockResolvedValueOnce(Response.json({ success: true }));
  vi.stubGlobal("fetch", transfer);
  const save = vi.fn(async (_state: Record<string, unknown>) => undefined);
  expect(
    await Effect.runPromise(story(clip, {}, save).pipe(Effect.flip))
  ).toMatchObject({ code: "PUBLISH_CONTINUATION" });
  const state = save.mock.calls.at(-1)![0];
  expect(await Effect.runPromise(story(clip, state, save))).toMatchObject({
    platformPostId: "77",
    platformPostUrl: "https://facebook.com/stories/77",
  });
  expect(post).toHaveBeenCalledTimes(2);
  expect(post.mock.calls[1][0]).toContain("/page/video_stories");
  expect(post.mock.calls[1][1]).toEqual({
    upload_phase: "finish",
    video_id: "123",
  });
  expect(transfer).toHaveBeenCalledTimes(2);
  expect(get.mock.calls[0][0]).toContain("/page/stories");
});
it("rejects invalid stories and incompatible checkpoints before any upload", async () => {
  const post = vi
    .spyOn(axios, "post")
    .mockRejectedValue(new Error("unexpected"));
  for (const input of [
    story(photo, {}, undefined, "caption"),
    story({ ...clip, durationSeconds: 61 }),
    story({ ...photo, altText: "caption" }),
    story(photo, {
      facebookPageId: "other",
      facebookStoryMediaId: "123",
      facebookStoryType: "photo",
      facebookPolls: 0,
    }),
    story(clip, {
      facebookReelId: "123",
      facebookPageId: "page",
      facebookPolls: 0,
    }),
  ]) {
    await Effect.runPromise(input.pipe(Effect.flip));
  }
  expect(post).not.toHaveBeenCalled();
});

it("never sends a Page token to an unrelated Story upload host", async () => {
  vi.spyOn(axios, "post").mockResolvedValue({
    data: {
      video_id: "123",
      upload_url: "https://upload.test/video-upload/v23.0/123",
    },
  });
  const send = vi.fn();
  vi.stubGlobal("fetch", send);
  await Effect.runPromise(story(clip).pipe(Effect.flip));
  expect(send).not.toHaveBeenCalled();
});
it("does not repeat a Story after an unsafe numeric post ID or an exhausted lookup", async () => {
  const post = vi
    .spyOn(axios, "post")
    .mockResolvedValueOnce({ data: { id: "123" } })
    .mockResolvedValueOnce({
      data: { success: true, post_id: Number.MAX_SAFE_INTEGER + 1 },
    });
  const save = vi.fn(async (_state: Record<string, unknown>) => undefined);
  expect(
    await Effect.runPromise(story(photo, {}, save).pipe(Effect.flip))
  ).toMatchObject({ code: "PUBLISH_CONTINUATION" });
  const get = vi.spyOn(axios, "get").mockResolvedValue({
    data: {
      data: [
        {
          media_type: "photo",
          media_id: "124",
          post_id: "77",
          status: "PUBLISHED",
        },
      ],
    },
  });
  const final = { ...save.mock.calls[0][0], facebookPolls: 29 };
  expect(
    await Effect.runPromise(story(photo, final, save).pipe(Effect.flip))
  ).toMatchObject({ code: "AMBIGUOUS_PUBLISH", retryable: false });
  expect(post).toHaveBeenCalledTimes(2);
  expect(get).toHaveBeenCalledTimes(1);
});

it.each([
  "other_2",
  "../me",
  "page_2?query=1",
])("stops before reading a malformed or unrelated feed receipt %s", async (id) => {
  vi.spyOn(axios, "post").mockResolvedValueOnce({ data: { id } });
  const get = vi.spyOn(axios, "get").mockRejectedValue(new Error("unexpected"));
  expect(
    await Effect.runPromise(feed("PUBLIC").pipe(Effect.flip))
  ).toMatchObject({ code: "AMBIGUOUS_PUBLISH" });
  expect(get).not.toHaveBeenCalled();
});
it.each([
  ["page_3", "https://facebook.com/page/posts/3"],
  ["page_2", "https://facebook.com/l.php?u=https://example.org"],
  ["page_2", "https://example.org/page/posts/2"],
])("discards unrelated feed links while retaining delivery %s %s", async (id, permalink_url) => {
  vi.spyOn(axios, "post").mockResolvedValueOnce({ data: { id: "page_2" } });
  vi.spyOn(axios, "get").mockResolvedValueOnce({ data: { id, permalink_url } });
  expect(await Effect.runPromise(feed("PUBLIC"))).toMatchObject({
    platformPostId: "page_2",
    platformPostUrl: "",
  });
});

it.each([
  "999",
  undefined,
])("rejects a Reel publication response with video ID %s", async (id) => {
  const save = vi.fn().mockResolvedValue(undefined);
  vi.spyOn(axios, "get").mockResolvedValue({
    data: {
      id,
      status: {
        video_status: "ready",
        publishing_phase: { publish_status: "published" },
      },
    },
  });
  expect(
    await Effect.runPromise(
      feed("PUBLIC", reel, checkpoint, save).pipe(Effect.flip)
    )
  ).toMatchObject({ code: "AMBIGUOUS_PUBLISH" });
  expect(save).not.toHaveBeenCalled();
});
it("never accepts a Story from another Page in the create response or the listing", async () => {
  const post = vi
    .spyOn(axios, "post")
    .mockResolvedValueOnce({ data: { id: "123" } })
    .mockResolvedValueOnce({ data: { success: true, post_id: "88_456" } });
  const get = vi.spyOn(axios, "get").mockResolvedValue({
    data: { data: [{ ...listedStory, post_id: "88_456" }] },
  });
  const save = vi.fn(async (_state: Record<string, unknown>) => undefined);
  let state = {};
  for (let n = 1; n <= 2; n++) {
    expect(
      await Effect.runPromise(story(photo, state, save).pipe(Effect.flip))
    ).toMatchObject({ code: "PUBLISH_CONTINUATION" });
    state = save.mock.calls.at(-1)![0];
    expect(state).toMatchObject({
      facebookStoryMediaId: "123",
      facebookPolls: n,
    });
  }
  expect(post).toHaveBeenCalledTimes(2);
  expect(get).toHaveBeenCalledOnce();
});
it.each([
  false,
  true,
])("saves the Page post before optional link discovery (storage failed: %s)", async (failed) => {
  const post = vi
    .spyOn(axios, "post")
    .mockResolvedValueOnce({ data: { id: "page_123" } });
  const save = vi.fn().mockResolvedValue(undefined);
  if (failed) {
    save
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("lost lease"));
  }
  const get = vi.spyOn(axios, "get").mockResolvedValueOnce({
    data: {
      id: "page_123",
      permalink_url: "https://www.facebook.com/page/posts/123",
    },
  });
  const result = await Effect.runPromise(feed("PUBLIC", [], {}, save));
  expect(save).toHaveBeenNthCalledWith(
    1,
    {
      stage: "facebook_feed_publishing",
      postId: "post",
      connectionId: "facebook",
      profileId: "page",
    },
    { beforePublishTo: "page" }
  );
  expect(save).toHaveBeenNthCalledWith(2, {
    platform: "FACEBOOK",
    profileId: "page",
    connectionId: "facebook",
    postId: "post",
    kind: "feed",
    remoteId: "page_123",
  });
  expect(result.platformPostId).toBe("page_123");
  expect(post).toHaveBeenCalledOnce();
  if (failed) {
    expect(get).not.toHaveBeenCalled();
    expect(result.platformPostUrl).toBe("");
  } else {
    expect(save.mock.invocationCallOrder[1]).toBeLessThan(
      get.mock.invocationCallOrder[0]
    );
    expect(result.platformPostUrl).toBe(
      "https://www.facebook.com/page/posts/123"
    );
  }
});

it("does not repeat a Page feed write after a lost response", async () => {
  const post = vi.spyOn(axios, "post").mockRejectedValue(new Error("timeout"));
  const save = vi.fn().mockResolvedValue(undefined);
  const error = await Effect.runPromise(
    feed("PUBLIC", [], {}, save).pipe(Effect.flip)
  );
  expect(error.code).toBe("AMBIGUOUS_PUBLISH");
  const marker = save.mock.calls[0]![0];
  expect(marker.stage).toBe("facebook_feed_publishing");
  expect(
    (
      await Effect.runPromise(
        feed("PUBLIC", [], marker, save).pipe(Effect.flip)
      )
    ).code
  ).toBe("AMBIGUOUS_PUBLISH");
  expect(post).toHaveBeenCalledTimes(1);
});

it("checks Page upload URLs as well as the photo and Reel limits", () => {
  const image: MediaType = {
    mediaType: "IMAGE",
    url: "https://media.test/photo.jpg",
  };
  const video: MediaType = {
    mediaType: "VIDEO",
    url: "https://media.test/reel.mp4",
  };
  const check = (...media: MediaType[]) =>
    facebookRules.validate({ text: "Page", media });
  const album = Array.from({ length: 10 }, () => image);
  expect(check(...album).valid).toBe(true);
  expect(check(video).valid).toBe(true);
  expect(check(...album, image).valid).toBe(false);
  expect(check(image, video).valid).toBe(false);
  expect(check({ ...image, url: " " }).valid).toBe(false);
  expect(check({ ...image, mediaType: "DOCUMENT" }).valid).toBe(false);
});
