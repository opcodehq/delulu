import type { MediaType } from "@delulu/core/publishing/post";
import axios from "axios";
import { Effect, Layer } from "effect";
import { afterEach, expect, it, vi } from "vitest";
import { ConnectionStore } from "../../services/connection-store";
import { facebookPublisher } from "./publish";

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
      video_id: "video",
      upload_url: "https://upload.test/video",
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
  destinationLink?: string
) =>
  facebookPublisher
    .publish({
      providerState,
      persistProviderState,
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
      data: { video_id: "video", upload_url: "https://upload.test/video" },
    })
    .mockResolvedValueOnce({ data: { success: true } });
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(
        new Response("video", { headers: { "content-length": "5" } })
      )
      .mockResolvedValueOnce(new Response("ok"))
  );
  const get = vi.spyOn(axios, "get");
  if (state === "unavailable") {
    get.mockRejectedValue(new Error("unavailable"));
  } else {
    get.mockResolvedValue({
      data: {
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
      success: { platformPostId: "video" },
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
      data: { video_id: "123", upload_url: "https://upload.test/video" },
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
    .mockResolvedValueOnce(new Response("ok"));
  vi.stubGlobal("fetch", transfer);
  const get = vi
    .spyOn(axios, "get")
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce({
      data: {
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
  vi.spyOn(axios, "get").mockResolvedValue({
    data: { permalink_url: "https://facebook.com/page_2" },
  });
  const result = await Effect.runPromise(
    feed("PUBLIC", [], undefined, undefined, link)
  );
  expect(result.platformPostId).toBe("page_2");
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
