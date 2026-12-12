import axios from "axios";
import { Effect, Layer } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runPublish } from "../../runtime";
import { ConnectionStore } from "../../services/connection-store";
import { threadsPublisher } from "./publish";
import { threadsRules } from "./rules";

const Store = Layer.succeed(ConnectionStore, {
  getSocialProviderWithDecryptedTokens: () =>
    Effect.succeed({
      _id: "connection_threads",
      socialType: "THREADS" as const,
      accessToken: "threads-access",
      expiresIn: Date.now() + 12 * 60 * 60 * 1000,
      profileId: "threads-profile",
      username: "threads-user",
    }),
  updateSocialProvider: () => Effect.void,
});

const content = (
  segments: Array<{
    text: string;
    media: Array<{
      mediaType: "IMAGE" | "VIDEO";
      url: string;
      altText?: string;
    }>;
  }>
) => ({
  postId: "post_threads",
  socialProviderId: "connection_threads",
  content: segments.map((segment, order) => ({
    order,
    name: `Segment ${order + 1}`,
    tags: [],
    ...segment,
  })),
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("Threads publishing", () => {
  it("publishes text and returns the provider permalink", async () => {
    const post = vi
      .spyOn(axios, "post")
      .mockResolvedValueOnce({ data: { id: "container_1" } })
      .mockResolvedValueOnce({ data: { id: "thread_1" } });
    vi.spyOn(axios, "get")
      .mockResolvedValueOnce({ data: { status: "FINISHED" } })
      .mockResolvedValueOnce({
        data: { permalink: "https://www.threads.net/@threads-user/post/1" },
      });

    const result = await Effect.runPromise(
      threadsPublisher
        .publish({
          socialProviderId: "connection_threads",
          content: content([{ text: "Hello Threads", media: [] }]),
        })
        .pipe(Effect.provide(Store))
    );

    expect(result).toMatchObject({
      platformPostId: "thread_1",
      platformPostUrl: "https://www.threads.net/@threads-user/post/1",
    });
    const createUrl = new URL(String(post.mock.calls[0]?.[0]));
    expect(createUrl.searchParams.get("media_type")).toBe("TEXT");
    expect(createUrl.searchParams.get("text")).toBe("Hello Threads");
  });

  it("creates child containers before publishing an image carousel", async () => {
    const post = vi
      .spyOn(axios, "post")
      .mockResolvedValueOnce({ data: { id: "child_1" } })
      .mockResolvedValueOnce({ data: { id: "child_2" } })
      .mockResolvedValueOnce({ data: { id: "carousel_1" } })
      .mockResolvedValueOnce({ data: { id: "thread_carousel" } });
    vi.spyOn(axios, "get")
      .mockResolvedValueOnce({ data: { status: "FINISHED" } })
      .mockResolvedValueOnce({
        data: {
          permalink: "https://www.threads.net/@threads-user/post/carousel",
        },
      });

    await Effect.runPromise(
      threadsPublisher
        .publish({
          socialProviderId: "connection_threads",
          content: content([
            {
              text: "Carousel",
              media: [
                {
                  mediaType: "IMAGE",
                  url: "https://media.test/one.jpg",
                  altText: "Morning light",
                },
                { mediaType: "IMAGE", url: "https://media.test/two.jpg" },
              ],
            },
          ]),
        })
        .pipe(Effect.provide(Store))
    );

    const childUrls = post.mock.calls
      .slice(0, 2)
      .map((call) => new URL(String(call[0])));
    expect(
      childUrls.every(
        (url) => url.searchParams.get("is_carousel_item") === "true"
      )
    ).toBe(true);
    expect(childUrls[0]?.searchParams.get("alt_text")).toBe("Morning light");
    expect(childUrls.every((url) => !url.searchParams.has("text"))).toBe(true);
    const carouselUrl = new URL(String(post.mock.calls[2]?.[0]));
    expect(carouselUrl.searchParams.get("text")).toBe("Carousel");
    expect(carouselUrl.searchParams.get("media_type")).toBe("CAROUSEL");
    expect(carouselUrl.searchParams.get("children")).toBe("child_1,child_2");
  });

  it("publishes ordered segments as replies to the previous post", async () => {
    const post = vi
      .spyOn(axios, "post")
      .mockResolvedValueOnce({ data: { id: "container_1" } })
      .mockResolvedValueOnce({ data: { id: "thread_1" } })
      .mockResolvedValueOnce({ data: { id: "container_2" } })
      .mockResolvedValueOnce({ data: { id: "thread_2" } });
    vi.spyOn(axios, "get")
      .mockResolvedValueOnce({ data: { status: "FINISHED" } })
      .mockResolvedValueOnce({ data: { status: "FINISHED" } })
      .mockResolvedValueOnce({
        data: { permalink: "https://www.threads.net/@threads-user/post/1" },
      });

    const result = await Effect.runPromise(
      threadsPublisher
        .publish({
          socialProviderId: "connection_threads",
          persistProviderState: vi.fn().mockResolvedValue(undefined),
          content: content([
            { text: "First", media: [] },
            { text: "Second", media: [] },
          ]),
        })
        .pipe(Effect.provide(Store))
    );

    const replyUrl = new URL(String(post.mock.calls[2]?.[0]));
    expect(replyUrl.searchParams.get("reply_to_id")).toBe("thread_1");
    expect(result.platformPostId).toBe("thread_1");
  });

  it("resumes a rejected mixed carousel as a reply without duplicating the first segment", async () => {
    const post = vi
      .spyOn(axios, "post")
      .mockResolvedValueOnce({ data: { id: "first_container" } })
      .mockResolvedValueOnce({ data: { id: "root" } })
      .mockResolvedValueOnce({ data: { id: "photo" } })
      .mockResolvedValueOnce({ data: { id: "video" } })
      .mockResolvedValueOnce({ data: { id: "retry_photo" } })
      .mockResolvedValueOnce({ data: { id: "retry_video" } })
      .mockResolvedValueOnce({ data: { id: "carousel" } })
      .mockResolvedValueOnce({ data: { id: "reply" } });
    const get = vi.spyOn(axios, "get").mockImplementation(async (url) => {
      if (url.endsWith("/video")) {
        return { data: { status: "ERROR", error_message: "bad encode" } };
      }
      if (url.endsWith("/root")) {
        return {
          data: { permalink: "https://www.threads.net/@user/post/root" },
        };
      }
      return { data: { status: "FINISHED" } };
    });
    let providerState: Record<string, unknown> = {};
    const run = () =>
      runPublish(
        "THREADS",
        {
          socialProviderId: "connection_threads",
          content: content([
            { text: "First", media: [] },
            {
              text: "Second",
              media: [
                { mediaType: "IMAGE", url: "https://media.test/photo.jpg" },
                { mediaType: "VIDEO", url: "https://media.test/video.mp4" },
              ],
            },
          ]),
          providerState,
          persistProviderState: async (state) => {
            providerState = state;
          },
        },
        Store
      );
    expect(await run()).toMatchObject({ status: "FAILED", retrySafe: true });
    expect(providerState).toEqual({ publishedSegmentIds: ["root"] });
    expect(post).toHaveBeenCalledTimes(4);
    expect(await run()).toMatchObject({
      status: "PUBLISHED",
      result: { platformPostId: "root" },
    });
    expect(providerState).toEqual({ publishedSegmentIds: ["root", "reply"] });
    expect(post).toHaveBeenCalledTimes(8);
    const parent = new URL(String(post.mock.calls[6]?.[0]));
    expect(parent.searchParams.get("children")).toBe("retry_photo,retry_video");
    expect(parent.searchParams.get("reply_to_id")).toBe("root");
    expect(get.mock.calls.some(([url]) => url.endsWith("/retry_video"))).toBe(
      true
    );
    await run();
    expect(post).toHaveBeenCalledTimes(8);
  });

  it("keeps the accepted post identity if permalink lookup fails", async () => {
    const post = vi
      .spyOn(axios, "post")
      .mockResolvedValueOnce({ data: { id: "container" } })
      .mockResolvedValueOnce({ data: { id: "published" } });
    vi.spyOn(axios, "get")
      .mockResolvedValueOnce({ data: { status: "FINISHED" } })
      .mockRejectedValueOnce(new Error("unavailable"));
    const outcome = await runPublish(
      "THREADS",
      {
        socialProviderId: "connection_threads",
        content: content([{ text: "Hello", media: [] }]),
      },
      Store
    );
    expect(outcome).toMatchObject({
      status: "PUBLISHED",
      result: { platformPostId: "published", platformPostUrl: "" },
    });
    expect(post).toHaveBeenCalledTimes(2);
  });

  it("never treats an unacknowledged publish as a safe rejection", async () => {
    vi.spyOn(axios, "post")
      .mockResolvedValueOnce({ data: { id: "container" } })
      .mockResolvedValueOnce({ data: {} });
    vi.spyOn(axios, "get").mockResolvedValue({ data: { status: "FINISHED" } });
    const persistProviderState = vi.fn();
    const outcome = await runPublish(
      "THREADS",
      {
        socialProviderId: "connection_threads",
        content: content([{ text: "Hello", media: [] }]),
        persistProviderState,
      },
      Store
    );
    expect(outcome).toMatchObject({
      status: "FAILED",
      retrySafe: false,
      retryable: false,
    });
    expect(persistProviderState).not.toHaveBeenCalled();
  });

  it("accepts mixed image and video carousels", () => {
    expect(
      threadsRules.validate({
        text: "Mixed media",
        media: [
          { mediaType: "IMAGE", url: "https://media.test/one.jpg" },
          { mediaType: "VIDEO", url: "https://media.test/video.mp4" },
        ],
      })
    ).toEqual({
      valid: true,
      errors: [],
    });
  });
});

describe("Threads carousel limits", () => {
  it("accepts twenty items and rejects a twenty-first item or a document", () => {
    const media: { mediaType: "IMAGE" | "VIDEO"; url: string }[] = Array.from(
      { length: 20 },
      (_, index) => ({
        mediaType: index % 2 ? "VIDEO" : "IMAGE",
        url: `https://media.test/${index}`,
      })
    );
    expect(threadsRules.validate({ text: "", media }).valid).toBe(true);
    expect(
      threadsRules.validate({ text: "", media: [...media, media[0]!] }).valid
    ).toBe(false);
    expect(
      threadsRules.validate({
        text: "",
        media: [{ mediaType: "DOCUMENT", url: "https://media.test/file.pdf" }],
      }).valid
    ).toBe(false);
  });
});
