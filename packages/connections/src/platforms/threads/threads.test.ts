import axios from "axios";
import { Effect, Layer } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runPublish } from "../../runtime";
import { ConnectionStore } from "../../services/connection-store";
import { threadsAuth } from "./auth";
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
  vi.unstubAllEnvs();
});

describe("Threads publishing", () => {
  it("publishes text and returns the provider permalink", async () => {
    const post = vi
      .spyOn(axios, "post")
      .mockResolvedValueOnce({ data: { id: "container_1" } })
      .mockResolvedValueOnce({ data: { id: "101" } });
    vi.spyOn(axios, "get")
      .mockResolvedValueOnce({ data: { status: "FINISHED" } })
      .mockResolvedValueOnce({
        data: { permalink: "https://www.threads.net/@threads-user/post/1" },
      });

    const result = await Effect.runPromise(
      threadsPublisher
        .publish({
          socialProviderId: "connection_threads",
          content: {
            ...content([{ text: "Hello Threads", media: [] }]),
            providerSettings: {
              type: "THREADS",
              socialProviderId: "connection_threads",
              settings: { replyControl: "following" },
            },
          },
        })
        .pipe(Effect.provide(Store))
    );

    expect(result).toMatchObject({
      platformPostId: "101",
      platformPostUrl: "https://www.threads.net/@threads-user/post/1",
    });
    const createUrl = new URL(String(post.mock.calls[0]?.[0]));
    expect(createUrl.searchParams.get("reply_control")).toBe(
      "accounts_you_follow"
    );
    expect(createUrl.searchParams.get("media_type")).toBe("TEXT");
    expect(createUrl.searchParams.get("text")).toBe("Hello Threads");
  });

  it("creates child containers before publishing an image carousel", async () => {
    const post = vi
      .spyOn(axios, "post")
      .mockResolvedValueOnce({ data: { id: "child_1" } })
      .mockResolvedValueOnce({ data: { id: "child_2" } })
      .mockResolvedValueOnce({ data: { id: "carousel_1" } })
      .mockResolvedValueOnce({ data: { id: "105" } });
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
    expect(
      childUrls.every(
        (url) =>
          !(
            url.searchParams.has("reply_control") ||
            url.searchParams.has("topic_tag")
          )
      )
    ).toBe(true);
    expect(childUrls[0]?.searchParams.get("alt_text")).toBe("Morning light");
    expect(childUrls.every((url) => !url.searchParams.has("text"))).toBe(true);
    const carouselUrl = new URL(String(post.mock.calls[2]?.[0]));
    expect(carouselUrl.searchParams.get("reply_control")).toBe("everyone");
    expect(carouselUrl.searchParams.get("text")).toBe("Carousel");
    expect(carouselUrl.searchParams.get("media_type")).toBe("CAROUSEL");
    expect(carouselUrl.searchParams.get("children")).toBe("child_1,child_2");
  });

  it("publishes ordered segments as replies to the previous post", async () => {
    const post = vi
      .spyOn(axios, "post")
      .mockResolvedValueOnce({ data: { id: "container_1" } })
      .mockResolvedValueOnce({ data: { id: "101" } })
      .mockResolvedValueOnce({ data: { id: "container_2" } })
      .mockResolvedValueOnce({ data: { id: "102" } });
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
    expect(replyUrl.searchParams.get("reply_to_id")).toBe("101");
    expect(result.platformPostId).toBe("101");
  });

  it("holds a Threads reply after a lost publication response without resending the root or reply", async () => {
    let state: Record<string, unknown> = {};
    const run = () =>
      runPublish(
        "THREADS",
        {
          socialProviderId: "connection_threads",
          content: content([
            { text: "First", media: [] },
            { text: "Reply", media: [] },
          ]),
          providerState: state,
          persistProviderState: async (value) => {
            state = value;
          },
        },
        Store
      );
    const post = vi
      .spyOn(axios, "post")
      .mockResolvedValueOnce({ data: { id: "container" } })
      .mockResolvedValueOnce({ data: { id: "101" } })
      .mockResolvedValueOnce({ data: { id: "container2" } })
      .mockRejectedValue(new Error("lost response"));
    vi.spyOn(axios, "get").mockResolvedValue({ data: { status: "FINISHED" } });
    expect(await run()).toMatchObject({ status: "FAILED", retrySafe: false });
    expect(state).toMatchObject({
      creatingSegment: true,
      publishedSegmentIds: ["101"],
    });
    expect(await run()).toMatchObject({ status: "FAILED", retrySafe: false });
    expect(post).toHaveBeenCalledTimes(4);
  });
  it("resumes a rejected mixed carousel as a reply without duplicating the first segment", async () => {
    const post = vi
      .spyOn(axios, "post")
      .mockResolvedValueOnce({ data: { id: "first_container" } })
      .mockResolvedValueOnce({ data: { id: "103" } })
      .mockResolvedValueOnce({ data: { id: "photo" } })
      .mockResolvedValueOnce({ data: { id: "video" } })
      .mockResolvedValueOnce({ data: { id: "retry_photo" } })
      .mockResolvedValueOnce({ data: { id: "retry_video" } })
      .mockResolvedValueOnce({ data: { id: "carousel" } })
      .mockResolvedValueOnce({ data: { id: "104" } });
    const get = vi.spyOn(axios, "get").mockImplementation(async (url) => {
      if (url.endsWith("/video")) {
        return { data: { status: "ERROR", error_message: "bad encode" } };
      }
      if (url.endsWith("/103")) {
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
          content: {
            providerSettings: {
              socialProviderId: "connection_threads",
              type: "THREADS",
              settings: {
                replyControl: "mentioned",
                topicTag: "City art",
                previewLink: "https://example.test/city?a=1&b=2",
              },
            },
            ...content([
              { text: "First", media: [] },
              {
                text: "Second",
                media: [
                  { mediaType: "IMAGE", url: "https://media.test/photo.jpg" },
                  { mediaType: "VIDEO", url: "https://media.test/video.mp4" },
                ],
              },
            ]),
          },
          providerState,
          persistProviderState: async (state) => {
            providerState = state;
          },
        },
        Store
      );
    expect(await run()).toMatchObject({ status: "FAILED", retrySafe: true });
    const threadTarget = {
      platform: "THREADS",
      profileId: "threads-profile",
      postId: "post_threads",
      connectionId: "connection_threads",
      segmentCount: 2,
    };
    expect(providerState).toEqual({
      threadTarget,
      publishedSegmentIds: ["103"],
    });
    expect(post).toHaveBeenCalledTimes(4);
    expect(await run()).toMatchObject({
      status: "PUBLISHED",
      result: { platformPostId: "103" },
    });
    expect(providerState).toEqual({
      threadTarget,
      publishedSegmentIds: ["103", "104"],
    });
    expect(post).toHaveBeenCalledTimes(8);
    const root = new URL(String(post.mock.calls[0]?.[0]));
    expect(root.searchParams.get("topic_tag")).toBe("City art");
    expect(root.searchParams.get("reply_control")).toBe("mentioned_only");
    expect(root.searchParams.get("link_attachment")).toBe(
      "https://example.test/city?a=1&b=2"
    );
    const parent = new URL(String(post.mock.calls[6]?.[0]));
    expect(parent.searchParams.get("reply_control")).toBe("mentioned_only");
    expect(parent.searchParams.has("topic_tag")).toBe(false);
    expect(parent.searchParams.has("link_attachment")).toBe(false);
    expect(parent.searchParams.get("children")).toBe("retry_photo,retry_video");
    expect(parent.searchParams.get("reply_to_id")).toBe("103");
    expect(get.mock.calls.some(([url]) => url.endsWith("/retry_video"))).toBe(
      true
    );
    await run();
    expect(post).toHaveBeenCalledTimes(8);
  });

  it("refuses cross-account settings and incompatible links before creating a container", async () => {
    const post = vi
      .spyOn(axios, "post")
      .mockRejectedValue(new Error("unexpected provider call"));
    for (const socialProviderId of ["other", "connection_threads"]) {
      const outcome = await runPublish(
        "THREADS",
        {
          socialProviderId: "connection_threads",
          content: {
            ...content([
              {
                text: "Image",
                media: [
                  { mediaType: "IMAGE", url: "https://example.test/1.jpg" },
                ],
              },
            ]),
            providerSettings: {
              type: "THREADS",
              socialProviderId,
              settings: {
                replyControl: "mentioned",
                ...(socialProviderId === "other"
                  ? {}
                  : { previewLink: "https://example.test" }),
              },
            },
          },
        },
        Store
      );
      expect(outcome.status).toBe("FAILED");
    }
    expect(post).not.toHaveBeenCalled();
  });

  it("keeps the accepted post identity if permalink lookup fails", async () => {
    const post = vi
      .spyOn(axios, "post")
      .mockResolvedValueOnce({ data: { id: "container" } })
      .mockResolvedValueOnce({ data: { id: "106" } });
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
      result: { platformPostId: "106", platformPostUrl: "" },
    });
    expect(post).toHaveBeenCalledTimes(2);
  });

  it("never treats an unacknowledged publish as a safe rejection", async () => {
    const post = vi
      .spyOn(axios, "post")
      .mockResolvedValueOnce({ data: { id: "container" } })
      .mockResolvedValueOnce({ data: {} });
    vi.spyOn(axios, "get").mockResolvedValue({ data: { status: "FINISHED" } });
    const persistProviderState = vi.fn().mockResolvedValue(undefined);
    const run = (providerState?: Record<string, unknown>) =>
      runPublish(
        "THREADS",
        {
          socialProviderId: "connection_threads",
          content: content([{ text: "Hello", media: [] }]),
          persistProviderState,
          providerState,
        },
        Store
      );
    const unknown = { status: "FAILED", retrySafe: false, retryable: false };
    expect(await run()).toMatchObject(unknown);
    const marker = persistProviderState.mock.calls[0]?.[0];
    expect(marker).toEqual({
      threadTarget: {
        platform: "THREADS",
        profileId: "threads-profile",
        postId: "post_threads",
        connectionId: "connection_threads",
        segmentCount: 1,
      },
      creatingSegment: true,
      publishedSegmentIds: [],
    });
    expect(persistProviderState.mock.calls[0]?.[1]).toEqual({
      beforePublishTo: "threads-profile",
    });
    expect(await run(marker)).toMatchObject(unknown);
    expect(persistProviderState).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledTimes(2);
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

it("only requests read access to insights when requested", async () => {
  for (const includeInsights of [undefined, false, true]) {
    const url = new URL(await threadsAuth.getConnectUrl({ includeInsights }));
    expect(url.searchParams.get("scope")?.split(",")).toEqual([
      "threads_basic",
      "threads_content_publish",
      ...(includeInsights ? ["threads_manage_insights"] : []),
    ]);
  }
});

const callback = () => ({
  code: "fixture-code",
  userId: "user",
  error: null,
  errorReason: null,
  temporaryStore: { get: vi.fn(), put: vi.fn(), delete: vi.fn() },
  upsert: vi.fn().mockResolvedValue({ status: "created" }),
});

it("keeps reporting credentials intact during exchange and off profile URLs", async () => {
  vi.stubEnv("THREADS_CLIENT_SECRET", "fixture+&secret");
  const request = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(Response.json({ access_token: "short+&access" }))
    .mockResolvedValueOnce(
      Response.json({ access_token: "long-token", expires_in: 3600 })
    )
    .mockResolvedValueOnce(Response.json({ id: "123", username: "example" }));
  const ctx = callback();
  await threadsAuth.handleCallback(ctx);
  const exchange = new URL(String(request.mock.calls[1]?.[0]));
  expect(exchange.searchParams.get("client_secret")).toBe("fixture+&secret");
  expect(exchange.searchParams.get("access_token")).toBe("short+&access");
  expect(String(request.mock.calls[2]?.[0])).not.toContain("long-token");
  expect(
    new Headers(request.mock.calls[2]?.[1]?.headers).get("Authorization")
  ).toBe("Bearer long-token");
  expect(
    request.mock.calls.every(([, init]) => init?.redirect === "manual")
  ).toBe(true);
  expect(ctx.upsert).toHaveBeenCalledWith(
    expect.objectContaining({ profileId: "123", accessToken: "long-token" })
  );
});
it("keeps token exchange diagnostics out of callback logs", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(Response.json({ access_token: "short" }))
    .mockResolvedValueOnce(new Response("private diagnostic", { status: 400 }));
  const ctx = callback();
  const result = await threadsAuth.handleCallback(ctx);
  expect(result.headers.get("location")).toContain("THREADS_003");
  expect(ctx.upsert).not.toHaveBeenCalled();
  expect(JSON.stringify(log.mock.calls)).not.toContain("private diagnostic");
});

describe("Threads sequence preflight", () => {
  it.each([
    { text: "  ", media: [] },
    { text: "x".repeat(501), media: [] },
    ...["", " ", "file:///video", "https://token@example.test/movie"].map(
      (url) => ({
        text: "reply",
        media: [{ mediaType: "VIDEO" as const, url }],
      })
    ),
  ])("rejects invalid pending segment %# before sending the root", async (segment) => {
    const post = vi
      .spyOn(axios, "post")
      .mockRejectedValue(new Error("unexpected provider call"));
    const persist = vi.fn(async () => undefined);
    const result = await runPublish(
      "THREADS",
      {
        socialProviderId: "connection_threads",
        persistProviderState: persist,
        content: content([{ text: "root", media: [] }, segment]),
      },
      Store
    );
    expect(post).not.toHaveBeenCalled();
    expect(persist).not.toHaveBeenCalled();
    expect(result).toMatchObject({ status: "FAILED", retrySafe: true });
  });
  it("does not need expired media from an accepted root to publish a valid reply", async () => {
    const post = vi
      .spyOn(axios, "post")
      .mockResolvedValueOnce({ data: { id: "container" } })
      .mockResolvedValueOnce({ data: { id: "102" } });
    vi.spyOn(axios, "get")
      .mockResolvedValueOnce({ data: { status: "FINISHED" } })
      .mockResolvedValueOnce({
        data: { id: "101", permalink: "https://www.threads.net/@a/post/a" },
      });
    const result = await runPublish(
      "THREADS",
      {
        socialProviderId: "connection_threads",
        providerState: { publishedSegmentIds: ["101"] },
        persistProviderState: async () => undefined,
        content: content([
          { text: "root", media: [{ mediaType: "IMAGE", url: "" }] },
          { text: "reply", media: [] },
        ]),
      },
      Store
    );
    expect(result).toMatchObject({
      status: "PUBLISHED",
      result: { platformPostId: "101" },
    });
    expect(post).toHaveBeenCalledTimes(2);
    expect(
      new URL(String(post.mock.calls[0]?.[0])).searchParams.get("reply_to_id")
    ).toBe("101");
  });
});
