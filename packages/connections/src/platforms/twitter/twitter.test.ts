import axios from "axios";
import { Effect, Layer } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ConnectionStore } from "../../services/connection-store";
import { twitterAuth } from "./auth";
import { twitterPublisher } from "./publish";

const xdk = vi.hoisted(() => ({
  articleCreateDraft: vi.fn(),
  articlePublish: vi.fn(),
  configs: [] as Record<string, unknown>[],
  create: vi.fn(),
  upload: vi.fn(),
  createMetadata: vi.fn(),
  initializeUpload: vi.fn(),
  appendUpload: vi.fn(),
  finalizeUpload: vi.fn(),
  getUploadStatus: vi.fn(),
}));

vi.mock("axios", () => ({ default: vi.fn() }));

vi.mock("@xdevplatform/xdk", () => ({
  Client: class {
    readonly posts = { create: xdk.create };
    readonly articles = {
      articleCreateDraft: xdk.articleCreateDraft,
      articlePublish: xdk.articlePublish,
    };
    readonly media = {
      upload: xdk.upload,
      createMetadata: xdk.createMetadata,
      initializeUpload: xdk.initializeUpload,
      appendUpload: xdk.appendUpload,
      finalizeUpload: xdk.finalizeUpload,
      getUploadStatus: xdk.getUploadStatus,
    };

    constructor(config: Record<string, unknown>) {
      xdk.configs.push(config);
    }
  },
}));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  xdk.configs.length = 0;
  xdk.create.mockReset();
  xdk.articleCreateDraft.mockReset();
  xdk.articlePublish.mockReset();
  xdk.upload.mockReset();
  xdk.createMetadata.mockReset();
  xdk.initializeUpload.mockReset();
  xdk.appendUpload.mockReset();
  xdk.finalizeUpload.mockReset();
  xdk.getUploadStatus.mockReset();
  vi.mocked(axios).mockReset();
});

const MEDIA_RANGE = /bytes=(\d+)-(\d+)/;
const mockMedia = (value: string) =>
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url, init) => {
      const bytes = new TextEncoder().encode(value);
      const range = new Headers(init?.headers).get("range")?.match(MEDIA_RANGE);
      const start = Number(range?.[1] ?? 0);
      const end = Number(range?.[2] ?? bytes.length - 1);
      return new Response(bytes.slice(start, end + 1), {
        status: 206,
        headers: {
          "content-range": `bytes ${start}-${end}/${bytes.length}`,
          "content-type": "application/octet-stream",
        },
      });
    })
  );

const currentStore = () =>
  Layer.succeed(ConnectionStore, {
    getSocialProviderWithDecryptedTokens: () =>
      Effect.succeed({
        _id: "connection_x",
        socialType: "TWITTER" as const,
        accessToken: "current-access",
        expiresIn: Date.now() + 12 * 60 * 60 * 1000,
        profileId: "x_user_1",
        username: "tester",
      }),
    updateSocialProvider: () => Effect.void,
  });

describe("X publishing token lifecycle", () => {
  it("refreshes and persists an expiring token before creating a post", async () => {
    vi.stubEnv("TWITTER_CLIENT_ID", "client");
    vi.stubEnv("TWITTER_CLIENT_SECRET", "secret");
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            access_token: "fresh-access",
            refresh_token: "fresh-refresh",
            expires_in: 7200,
          }),
          { status: 200 }
        )
      )
    );
    xdk.create.mockResolvedValue({ data: { id: "101" } });
    const update = vi.fn(() => Effect.void);
    const Store = Layer.succeed(ConnectionStore, {
      getSocialProviderWithDecryptedTokens: () =>
        Effect.succeed({
          _id: "connection_x",
          socialType: "TWITTER" as const,
          accessToken: "stale-access",
          refreshToken: "current-refresh",
          expiresIn: Date.now() + 30_000,
          profileId: "x_user_1",
          username: "tester",
        }),
      updateSocialProvider: update,
    });

    const result = await Effect.runPromise(
      twitterPublisher
        .publish({
          socialProviderId: "connection_x",
          content: {
            postId: "local_post_1",
            socialProviderId: "connection_x",
            content: [
              {
                order: 0,
                name: "Post",
                text: "Hello X",
                tags: [],
                media: [],
              },
            ],
          },
        })
        .pipe(Effect.provide(Store))
    );

    expect(result.platformPostId).toBe("101");
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({
        accessToken: "fresh-access",
        refreshToken: "fresh-refresh",
      })
    );
    expect(xdk.configs).toContainEqual({ accessToken: "fresh-access" });
  });

  it("stops when the selected X profile changes while acquiring the refresh lock", async () => {
    let reads = 0;
    const update = vi.fn(() => Effect.void);
    const store = Layer.succeed(ConnectionStore, {
      getSocialProviderWithDecryptedTokens: () =>
        Effect.sync(() => {
          const first = ++reads === 1;
          return {
            _id: "connection_x",
            socialType: "TWITTER" as const,
            accessToken: first ? "stale" : "other-token",
            refreshToken: "refresh",
            expiresIn: Date.now() + (first ? 0 : 12 * 3_600_000),
            profileId: first ? "selected" : "other",
          };
        }),
      updateSocialProvider: update,
      withTokenRefreshLock: (_id, refresh) => refresh,
    });
    xdk.create.mockResolvedValue({ data: { id: "101" } });
    const result = await Effect.runPromise(
      twitterPublisher
        .publish({
          socialProviderId: "connection_x",
          content: {
            postId: "post",
            socialProviderId: "connection_x",
            content: [
              { order: 0, name: "Post", text: "Hello", tags: [], media: [] },
            ],
          },
        })
        .pipe(Effect.provide(store), Effect.result)
    );
    expect(xdk.create).not.toHaveBeenCalled();
    expect(xdk.configs).toEqual([]);
    expect(update).not.toHaveBeenCalled();
    expect(result._tag).toBe("Failure");
  });

  it("resumes an interrupted thread from durable segment state", async () => {
    xdk.create
      .mockResolvedValueOnce({ data: { id: "102" } })
      .mockResolvedValueOnce({ data: { id: "103" } });
    const Store = Layer.succeed(ConnectionStore, {
      getSocialProviderWithDecryptedTokens: () =>
        Effect.succeed({
          _id: "connection_x",
          socialType: "TWITTER" as const,
          accessToken: "current-access",
          expiresIn: Date.now() + 12 * 60 * 60 * 1000,
          profileId: "x_user_1",
          username: "tester",
        }),
      updateSocialProvider: () => Effect.void,
    });
    const persistProviderState = vi.fn().mockResolvedValue(undefined);

    const result = await Effect.runPromise(
      twitterPublisher
        .publish({
          socialProviderId: "connection_x",
          providerState: { publishedSegmentIds: ["101"] },
          persistProviderState,
          content: {
            postId: "local_thread_1",
            socialProviderId: "connection_x",
            content: ["First", "Second", "Third"].map((text, order) => ({
              order,
              name: `Post ${order + 1}`,
              text,
              tags: [],
              media: [],
            })),
          },
        })
        .pipe(Effect.provide(Store))
    );

    expect(result.platformPostId).toBe("101");
    expect(xdk.create).toHaveBeenCalledTimes(2);
    expect(xdk.create).toHaveBeenNthCalledWith(1, {
      text: "Second",
      reply: { inReplyToTweetId: "101" },
    });
    expect(xdk.create).toHaveBeenNthCalledWith(2, {
      text: "Third",
      reply: { inReplyToTweetId: "102" },
    });
    expect(persistProviderState).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        creatingSegment: true,
        publishedSegmentIds: ["101"],
      }),
      { beforePublishTo: "x_user_1" }
    );
    expect(persistProviderState).toHaveBeenLastCalledWith({
      threadTarget: {
        platform: "TWITTER",
        postId: "local_thread_1",
        connectionId: "connection_x",
        profileId: "x_user_1",
        segmentCount: 3,
      },
      publishedSegmentIds: ["101", "102", "103"],
    });
  });
});

describe("X publishing formats", () => {
  it("does not retry when a created thread segment cannot be persisted", async () => {
    xdk.create.mockResolvedValue({ data: { id: "104" } });

    await expect(
      Effect.runPromise(
        twitterPublisher
          .publish({
            socialProviderId: "connection_x",
            persistProviderState: vi
              .fn()
              .mockResolvedValueOnce(undefined)
              .mockRejectedValue(new Error("database unavailable")),
            content: {
              postId: "local-persist-failure",
              socialProviderId: "connection_x",
              content: [
                {
                  order: 0,
                  name: "First",
                  text: "Created remotely",
                  tags: [],
                  media: [],
                },
                {
                  order: 1,
                  name: "Second",
                  text: "Must not be attempted",
                  tags: [],
                  media: [],
                },
              ],
            },
          })
          .pipe(Effect.provide(currentStore()))
      )
    ).rejects.toMatchObject({
      code: "AMBIGUOUS_PUBLISH",
      retryable: false,
    });
    expect(xdk.create).toHaveBeenCalledTimes(1);
  });

  it("does not automatically retry an unconfirmed create response", async () => {
    xdk.create.mockRejectedValue(new Error("connection reset"));

    await expect(
      Effect.runPromise(
        twitterPublisher
          .publish({
            socialProviderId: "connection_x",
            content: {
              postId: "local-ambiguous",
              socialProviderId: "connection_x",
              content: [
                {
                  order: 0,
                  name: "Post",
                  text: "Potentially accepted",
                  tags: [],
                  media: [],
                },
              ],
            },
          })
          .pipe(Effect.provide(currentStore()))
      )
    ).rejects.toMatchObject({
      code: "AMBIGUOUS_PUBLISH",
      retryable: false,
    });
  });

  it("publishes a single post with multiple images", async () => {
    mockMedia("image");
    xdk.createMetadata.mockResolvedValueOnce({ data: { id: "media-2" } });
    xdk.upload
      .mockResolvedValueOnce({ data: { id: "media-1" } })
      .mockResolvedValueOnce({ data: { id: "media-2" } });
    xdk.create.mockResolvedValue({ data: { id: "105" } });

    await Effect.runPromise(
      twitterPublisher
        .publish({
          socialProviderId: "connection_x",
          content: {
            postId: "local-post",
            socialProviderId: "connection_x",
            content: [
              {
                order: 0,
                name: "Images",
                text: "Two images",
                tags: [],
                media: [
                  { mediaType: "IMAGE", url: "https://media.test/1.jpg" },
                  {
                    mediaType: "IMAGE",
                    url: "https://media.test/2.png?signature=a.b",
                    altText: "Green fern",
                  },
                ],
              },
            ],
          },
        })
        .pipe(Effect.provide(currentStore()))
    );

    expect(xdk.upload).toHaveBeenCalledTimes(2);
    expect(xdk.createMetadata).toHaveBeenCalledOnce();
    expect(xdk.createMetadata).toHaveBeenCalledWith({
      id: "media-2",
      metadata: { altText: { text: "Green fern" } },
    });
    expect(xdk.createMetadata.mock.invocationCallOrder[0]).toBeLessThan(
      xdk.create.mock.invocationCallOrder[0]
    );
    expect(xdk.create).toHaveBeenCalledWith({
      text: "Two images",
      media: { mediaIds: ["media-1", "media-2"] },
    });
  });

  it.each([
    "range",
    "whole",
    "weak",
    "replaced",
  ])("uploads X video only from an unchanged source (%s)", async (mode) => {
    if (mode === "range") {
      mockMedia("video");
    } else {
      const media = (etag: string) =>
        new Response("video", {
          headers: { "content-length": "5", "content-type": "video/mp4", etag },
        });
      vi.stubGlobal(
        "fetch",
        vi
          .fn()
          .mockResolvedValueOnce(
            media(mode === "weak" ? 'W/"weak"' : '"original"')
          )
          .mockResolvedValueOnce(
            media(mode === "replaced" ? '"replacement"' : '"original"')
          )
      );
    }
    xdk.initializeUpload.mockResolvedValue({ data: { id: "media-video" } });
    xdk.appendUpload.mockResolvedValue({ data: {} });
    xdk.finalizeUpload.mockResolvedValue({ data: {} });
    xdk.create.mockResolvedValue({ data: { id: "106" } });

    const publishing = Effect.runPromise(
      twitterPublisher
        .publish({
          socialProviderId: "connection_x",
          content: {
            postId: "local-video",
            socialProviderId: "connection_x",
            content: [
              {
                order: 0,
                name: "Video",
                text: "Video post",
                tags: [],
                media: [
                  { mediaType: "VIDEO", url: "https://media.test/clip.mp4" },
                ],
              },
            ],
          },
        })
        .pipe(Effect.provide(currentStore()))
    );

    if (mode === "replaced") {
      await expect(publishing).rejects.toMatchObject({ code: "INVALID_MEDIA" });
      expect(xdk.initializeUpload).toHaveBeenCalledTimes(1);
      expect(xdk.appendUpload).not.toHaveBeenCalled();
      expect(xdk.finalizeUpload).not.toHaveBeenCalled();
      expect(xdk.create).not.toHaveBeenCalled();
      return;
    }
    await publishing;
    expect(xdk.initializeUpload).toHaveBeenCalledWith({
      totalBytes: 5,
      mediaType: "video/mp4",
      mediaCategory: "tweet_video",
    });
    expect(xdk.appendUpload).toHaveBeenCalledWith("media-video", {
      media: Buffer.from("video").toString("base64"),
      segmentIndex: 0,
    });
    expect(xdk.finalizeUpload).toHaveBeenCalledWith("media-video");
    expect(xdk.create).toHaveBeenCalledWith({
      text: "Video post",
      media: { mediaIds: ["media-video"] },
    });
  });
});

describe("X OAuth PKCE", () => {
  it("mints a fresh S256 verifier and stores it against signed state", async () => {
    vi.stubEnv("TWITTER_CLIENT_ID", "client");
    vi.stubEnv("TWITTER_CALLBACK_URL", "https://app.test/callback");
    const temporaryStore = {
      get: vi.fn().mockResolvedValue(null),
      put: vi.fn().mockResolvedValue(undefined),
      delete: vi.fn().mockResolvedValue(undefined),
    };

    const first = new URL(
      await twitterAuth.getConnectUrl({
        state: "signed-state-1",
        temporaryStore,
      })
    );
    const second = new URL(
      await twitterAuth.getConnectUrl({
        state: "signed-state-2",
        temporaryStore,
      })
    );

    expect(first.searchParams.get("code_challenge_method")).toBe("S256");
    expect(first.searchParams.get("code_challenge")).not.toBe("challenge");
    expect(second.searchParams.get("code_challenge")).not.toBe(
      first.searchParams.get("code_challenge")
    );
    expect(temporaryStore.put).toHaveBeenCalledTimes(2);
    expect(temporaryStore.put).toHaveBeenNthCalledWith(
      1,
      "oauth:twitter:pkce:signed-state-1",
      expect.any(String),
      { expirationTtl: 600 }
    );
  });

  it("uses and consumes the stored verifier during callback", async () => {
    vi.stubEnv("TWITTER_CLIENT_ID", "client");
    vi.stubEnv("TWITTER_CLIENT_SECRET", "secret");
    vi.stubEnv("TWITTER_CALLBACK_URL", "https://app.test/callback");
    const temporaryStore = {
      get: vi.fn().mockResolvedValue("stored-verifier"),
      put: vi.fn().mockResolvedValue(undefined),
      delete: vi.fn().mockResolvedValue(undefined),
    };
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            access_token: "access",
            refresh_token: "refresh",
            expires_in: 7200,
          }),
          { status: 200 }
        )
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            data: { id: "x_1", name: "Test", username: "tester" },
          }),
          { status: 200 }
        )
      );
    vi.stubGlobal("fetch", fetchMock);

    await twitterAuth.handleCallback({
      code: "authorization-code",
      error: null,
      errorReason: null,
      state: "signed-state",
      userId: "user_1",
      upsert: vi.fn().mockResolvedValue({ status: "created" }),
      temporaryStore,
    });

    const tokenRequest = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(tokenRequest[0]).toBe("https://api.x.com/2/oauth2/token");
    expect(String(tokenRequest[1].body)).toContain(
      "code_verifier=stored-verifier"
    );
    expect(temporaryStore.delete).toHaveBeenCalledWith(
      "oauth:twitter:pkce:signed-state"
    );
  });
});

describe("X quotes and Articles", () => {
  const content = (
    settings: import("@delulu/core/publishing/post").TwitterSettings,
    texts = ["First paragraph\nSecond paragraph"]
  ) => ({
    postId: "local-article",
    socialProviderId: "connection_x",
    providerSettings: {
      type: "TWITTER" as const,
      socialProviderId: "connection_x",
      settings,
    },
    content: texts.map((text, order) => ({
      order,
      name: "Post",
      text,
      tags: [],
      media: [] as import("@delulu/core/publishing/post").MediaType[],
    })),
  });
  const publish = (ctx: Parameters<typeof twitterPublisher.publish>[0]) =>
    Effect.runPromise(
      twitterPublisher.publish(ctx).pipe(Effect.provide(currentStore()))
    );
  it("stops before posting if X returns another attachment ID for a description", async () => {
    mockMedia("image");
    xdk.upload.mockResolvedValue({ data: { id: "media-1" } });
    xdk.createMetadata.mockResolvedValue({ data: { id: "other" } });
    const input = content({ replyRestriction: "everyone" });
    input.content[0].media.push({
      mediaType: "IMAGE",
      url: "https://media.test/a.jpg",
      altText: "Description",
    });
    await expect(
      publish({ content: input, socialProviderId: "connection_x" })
    ).rejects.toMatchObject({ code: "MEDIA_PROCESSING_FAILED" });
    expect(xdk.create).not.toHaveBeenCalled();
  });

  it("validates all thread attachments before sending the first post", async () => {
    const input = content({ replyRestriction: "everyone" }, [
      "first",
      "second",
    ]);
    input.content[1].media = Array.from({ length: 5 }, () => ({
      mediaType: "IMAGE" as const,
      url: "https://media.test/a.jpg",
    }));
    await expect(
      publish({ content: input, socialProviderId: "connection_x" })
    ).rejects.toMatchObject({ code: "INVALID_MEDIA" });
    expect(xdk.create).not.toHaveBeenCalled();
    expect(xdk.upload).not.toHaveBeenCalled();
  });

  it("rejects a GIF combined with another attachment", async () => {
    const input = content({ replyRestriction: "everyone" });
    input.content[0].media.push(
      { mediaType: "IMAGE", url: "https://media.test/a.gif?sig=x.y" },
      { mediaType: "IMAGE", url: "https://media.test/b.png" }
    );
    await expect(
      publish({ content: input, socialProviderId: "connection_x" })
    ).rejects.toMatchObject({ code: "INVALID_MEDIA" });
    expect(xdk.create).not.toHaveBeenCalled();
  });
  it("rejects an image URL returning a different media type", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response("data", {
          headers: { "content-length": "4", "content-type": "video/mp4" },
        })
      )
    );
    const input = content({ replyRestriction: "everyone" });
    input.content[0].media.push({
      mediaType: "IMAGE",
      url: "https://media.test/photo.jpg",
    });
    await expect(
      publish({ content: input, socialProviderId: "connection_x" })
    ).rejects.toMatchObject({ code: "INVALID_MEDIA" });
    expect(xdk.upload).not.toHaveBeenCalled();
    expect(xdk.create).not.toHaveBeenCalled();
  });
  const article = {
    replyRestriction: "everyone" as const,
    format: "article" as const,
    articleTitle: "My article",
  };

  it.each([
    0, 1, 2,
  ])("stops X video uploads after %i authorized writes", async (limit) => {
    mockMedia("video");
    const input = content({ replyRestriction: "everyone" });
    input.content[0].media.push({
      mediaType: "VIDEO",
      url: "https://media.test/clip.mp4",
    });
    xdk.initializeUpload.mockResolvedValue({ data: { id: "asset" } });
    xdk.appendUpload.mockResolvedValue({ data: {} });
    xdk.finalizeUpload.mockResolvedValue({ data: {} });
    const writes = () =>
      xdk.initializeUpload.mock.calls.length +
      xdk.appendUpload.mock.calls.length +
      xdk.finalizeUpload.mock.calls.length;
    const persist = vi.fn();
    await expect(
      publish({
        content: input,
        socialProviderId: "connection_x",
        isPublishActive: async (id) => id === "x_user_1" && writes() < limit,
        persistProviderState: persist,
      })
    ).rejects.toMatchObject({ code: "PROFILE_NOT_FOUND" });
    expect(writes()).toBe(limit);
    expect(xdk.create).not.toHaveBeenCalled();
    expect(persist).not.toHaveBeenCalled();
  });

  it.each([
    "image",
    "description",
    "draft",
  ])("stops before writing an X %s after disconnect", async (step) => {
    mockMedia("image");
    const input = content(
      step === "draft" ? article : { replyRestriction: "everyone" }
    );
    input.content[0].media.push({
      mediaType: "IMAGE",
      url: "https://media.test/cover.jpg",
      altText: step === "description" ? "A cover" : undefined,
    });
    xdk.upload.mockResolvedValue({ data: { id: "cover" } });
    const persist = vi.fn();
    await expect(
      publish({
        content: input,
        socialProviderId: "connection_x",
        isPublishActive: async (id) =>
          id === "x_user_1" &&
          step !== "image" &&
          !xdk.upload.mock.calls.length,
        persistProviderState: persist,
      })
    ).rejects.toMatchObject({ code: "PROFILE_NOT_FOUND" });
    expect(xdk.upload).toHaveBeenCalledTimes(step === "image" ? 0 : 1);
    expect(xdk.createMetadata).not.toHaveBeenCalled();
    expect(xdk.articleCreateDraft).not.toHaveBeenCalled();
    expect(xdk.create).not.toHaveBeenCalled();
    expect(persist).not.toHaveBeenCalled();
  });

  const poll = { options: ["Forest", "Sea"], durationMinutes: 30 };
  it.each([
    "verified",
    "subscribers",
  ] as const)("sends a single poll with %s replies on all segments", async (replyRestriction) => {
    xdk.create
      .mockResolvedValueOnce({ data: { id: "101" } })
      .mockResolvedValueOnce({ data: { id: "102" } });
    await publish({
      socialProviderId: "connection_x",
      content: content({ replyRestriction, poll }, ["Where?", "Thanks"]),
      persistProviderState: vi.fn().mockResolvedValue(undefined),
    });
    expect(xdk.create).toHaveBeenNthCalledWith(1, {
      text: "Where?",
      poll,
      replySettings: replyRestriction,
    });
    expect(xdk.create).toHaveBeenNthCalledWith(2, {
      text: "Thanks",
      reply: { inReplyToTweetId: "101" },
      replySettings: replyRestriction,
    });
  });
  it.each([
    "media",
    "quote",
    "article",
    "duration",
  ])("rejects a poll with invalid %s before transfer", async (conflict) => {
    const input = content({
      replyRestriction: "everyone",
      poll: conflict === "duration" ? { ...poll, durationMinutes: 3 } : poll,
      ...(conflict === "article" ? article : {}),
      ...(conflict === "quote" ? { quoteTweetId: "123" } : {}),
    });
    if (conflict === "media") {
      input.content[0].media.push({
        mediaType: "IMAGE",
        url: "https://media.test/p.jpg",
      });
    }
    await expect(
      publish({ socialProviderId: "connection_x", content: input })
    ).rejects.toThrow("poll");
    expect(xdk.create).not.toHaveBeenCalled();
    expect(xdk.upload).not.toHaveBeenCalled();
  });
  it("replies to the selected X post once and resumes under the last accepted segment", async () => {
    const parent = "1987654321098765432";
    const settings = {
      replyRestriction: "everyone" as const,
      replyToTweetId: "https://x.com/wiz/status/" + parent + "?s=20",
    };
    const input = {
      socialProviderId: "connection_x",
      content: content(settings, ["Response", "Details"]),
      persistProviderState: vi.fn().mockResolvedValue(undefined),
    };
    xdk.create
      .mockResolvedValueOnce({ data: { id: "101" } })
      .mockResolvedValueOnce({ data: { id: "102" } })
      .mockResolvedValueOnce({ data: { id: "102" } });
    const result = await publish(input);
    expect(result.platformPostId).toBe("101");
    expect(xdk.create).toHaveBeenNthCalledWith(1, {
      text: "Response",
      reply: { inReplyToTweetId: parent },
    });
    const follow = { text: "Details", reply: { inReplyToTweetId: "101" } };
    expect(xdk.create).toHaveBeenNthCalledWith(2, follow);
    await publish({
      ...input,
      providerState: { publishedSegmentIds: ["101"] },
    });
    expect(xdk.create).toHaveBeenNthCalledWith(3, follow);
    expect(xdk.create).toHaveBeenCalledTimes(3);
  });
  it.each([
    { replyToTweetId: "https://evil.test/wiz/status/123" },
    { replyToTweetId: " " },
    { replyToTweetId: "123", quoteTweetId: "456" },
    {
      replyToTweetId: "123",
      format: "article" as const,
      articleTitle: "Title",
    },
  ])("rejects a bad X reply before publishing %j", async (settings) => {
    await expect(
      publish({
        socialProviderId: "connection_x",
        content: content({ replyRestriction: "everyone", ...settings }),
        persistProviderState: vi.fn().mockResolvedValue(undefined),
      })
    ).rejects.toThrow("reply");
    expect(xdk.create).not.toHaveBeenCalled();
    expect(xdk.articleCreateDraft).not.toHaveBeenCalled();
  });
  it("quotes a URL only on the first segment and applies reply restrictions", async () => {
    xdk.create
      .mockResolvedValueOnce({ data: { id: "101" } })
      .mockResolvedValueOnce({ data: { id: "102" } });
    await publish({
      socialProviderId: "connection_x",
      content: content(
        {
          replyRestriction: "mentioned",
          quoteTweetId: "https://x.com/wiz/status/1234567890123456789?s=20",
        },
        ["Comment", "Follow-up"]
      ),
      persistProviderState: vi.fn().mockResolvedValue(undefined),
    });
    expect(xdk.create).toHaveBeenNthCalledWith(1, {
      text: "Comment",
      quoteTweetId: "1234567890123456789",
      replySettings: "mentionedUsers",
    });
    expect(xdk.create).toHaveBeenNthCalledWith(2, {
      text: "Follow-up",
      reply: { inReplyToTweetId: "101" },
      replySettings: "mentionedUsers",
    });
  });

  it.each([
    undefined,
    "101",
    "bad/id",
  ])("leaves the reply unconfirmed after an invalid X receipt %j", async (id) => {
    let state: Record<string, unknown> = {};
    const input = content({ replyRestriction: "everyone" }, ["Root", "Reply"]);
    const run = () =>
      publish({
        socialProviderId: "connection_x",
        content: input,
        providerState: state,
        persistProviderState: async (value) => {
          state = value;
        },
      });
    xdk.create
      .mockResolvedValueOnce({ data: { id: "101" } })
      .mockResolvedValueOnce({ data: { id } });
    await expect(run()).rejects.toMatchObject({ code: "AMBIGUOUS_PUBLISH" });
    expect(state).toMatchObject({
      creatingSegment: true,
      publishedSegmentIds: ["101"],
    });
    await expect(run()).rejects.toMatchObject({ code: "AMBIGUOUS_PUBLISH" });
    expect(xdk.create).toHaveBeenCalledTimes(2);
  });
  it.each([
    { publishedSegmentIds: ["101", "101"] },
    { publishedSegmentIds: ["bad/id"] },
    { articleId: "123" },
    { publishedSegmentIds: null },
  ])("never sends X posts from invalid progress %j", async (providerState) => {
    await expect(
      publish({
        socialProviderId: "connection_x",
        content: content({ replyRestriction: "everyone" }, ["First", "Second"]),
        providerState,
        persistProviderState: async () => undefined,
      })
    ).rejects.toMatchObject({ code: "AMBIGUOUS_PUBLISH" });
    expect(xdk.create).not.toHaveBeenCalled();
  });
  it("does not dispatch if the pre-create marker loses its lease", async () => {
    const input = content({ replyRestriction: "everyone" }, [
      "First",
      "Second",
    ]);
    await expect(
      publish({
        socialProviderId: "connection_x",
        content: input,
        persistProviderState: vi
          .fn()
          .mockRejectedValue(new Error("lease lost")),
      })
    ).rejects.toMatchObject({ code: "AMBIGUOUS_PUBLISH" });
    expect(xdk.create).not.toHaveBeenCalled();
  });
  it("rejects settings for another X connection without sending anything", async () => {
    const input = content({ replyRestriction: "everyone" });
    input.providerSettings.socialProviderId = "other";
    await expect(
      publish({ socialProviderId: "connection_x", content: input })
    ).rejects.toMatchObject({ code: "PUBLISH_REJECTED" });
    expect(xdk.create).not.toHaveBeenCalled();
  });
  it("does not re-quote when resuming a thread", async () => {
    xdk.create.mockResolvedValue({ data: { id: "102" } });
    await publish({
      socialProviderId: "connection_x",
      content: content({ replyRestriction: "following", quoteTweetId: "123" }, [
        "Comment",
        "Follow-up",
      ]),
      providerState: { publishedSegmentIds: ["101"] },
      persistProviderState: vi.fn().mockResolvedValue(undefined),
    });
    expect(xdk.create).toHaveBeenCalledTimes(1);
    expect(xdk.create).toHaveBeenCalledWith({
      text: "Follow-up",
      reply: { inReplyToTweetId: "101" },
      replySettings: "following",
    });
  });

  const draft = {
    articleId: "300",
    articleTarget: {
      postId: "local-article",
      connectionId: "connection_x",
      profileId: "x_user_1",
    },
  };
  it.each([
    { articleId: " " },
    { articleId: "300", articlePostId: "invalid" },
    { ...draft, publishingArticle: true },
    {
      ...draft,
      articleTarget: { ...draft.articleTarget, profileId: "foreign" },
    },
  ])("rejects unsafe Article progress %j", async (providerState) => {
    xdk.articlePublish.mockResolvedValue({ data: { postId: "301" } });
    await expect(
      publish({
        socialProviderId: "connection_x",
        content: content(article),
        providerState,
        persistProviderState: vi.fn(),
      })
    ).rejects.toMatchObject({ code: "AMBIGUOUS_PUBLISH" });
    expect(xdk.articlePublish).not.toHaveBeenCalled();
    expect(xdk.articleCreateDraft).not.toHaveBeenCalled();
  });

  it.each([
    "draft",
    "publish",
  ])("stops on mixed Article %s evidence", async (stage) => {
    const errors = [{ title: "uncertain" }];
    xdk.articleCreateDraft.mockResolvedValue({
      data: { id: "300" },
      errors: stage === "draft" ? errors : [],
    });
    xdk.articlePublish.mockResolvedValue({ data: { postId: "301" }, errors });
    const persist = vi.fn().mockResolvedValue(undefined);
    await expect(
      publish({
        socialProviderId: "connection_x",
        content: content(article),
        persistProviderState: persist,
      })
    ).rejects.toMatchObject({ code: "AMBIGUOUS_PUBLISH" });
    expect(xdk.articlePublish).toHaveBeenCalledTimes(stage === "draft" ? 0 : 1);
    if (stage === "publish") {
      expect(persist).toHaveBeenLastCalledWith(
        {
          ...draft,
          publishingArticle: true,
        },
        { beforePublishTo: "x_user_1" }
      );
    }
  });

  it("does not dispatch an Article if its publishing marker cannot be saved", async () => {
    await expect(
      publish({
        socialProviderId: "connection_x",
        content: content(article),
        providerState: draft,
        persistProviderState: vi.fn().mockRejectedValue(new Error("offline")),
      })
    ).rejects.toMatchObject({ code: "AMBIGUOUS_PUBLISH" });
    expect(xdk.articlePublish).not.toHaveBeenCalled();
  });

  it("saves Article draft progress before publishing a long body with a cover", async () => {
    mockMedia("image");
    xdk.upload.mockResolvedValue({ data: { id: "cover" } });
    xdk.articleCreateDraft.mockResolvedValue({ data: { id: "300" } });
    const persist = vi.fn().mockResolvedValue(undefined);
    xdk.articlePublish.mockImplementation(async () => {
      expect(persist).toHaveBeenNthCalledWith(1, draft);
      expect(persist).toHaveBeenLastCalledWith(
        {
          ...draft,
          publishingArticle: true,
        },
        { beforePublishTo: "x_user_1" }
      );
      return { data: { postId: "301" } };
    });
    const input = content(article, [
      "Long paragraph ".repeat(40) + "\nSecond paragraph",
    ]);
    input.content[0]!.media.push({
      mediaType: "IMAGE",
      url: "https://media.test/cover.jpg",
    });
    const result = await publish({
      socialProviderId: "connection_x",
      content: input,
      persistProviderState: persist,
    });
    expect(xdk.articleCreateDraft).toHaveBeenCalledWith({
      title: "My article",
      contentState: {
        blocks: [
          { text: "Long paragraph ".repeat(40), type: "unstyled" },
          { text: "Second paragraph", type: "unstyled" },
        ],
        entities: [],
      },
      coverMedia: { mediaId: "cover", mediaCategory: "tweet_image" },
    });
    expect(xdk.articlePublish).toHaveBeenCalledWith("300");
    expect(xdk.create).not.toHaveBeenCalled();
    expect(persist).toHaveBeenLastCalledWith({
      ...draft,
      articlePostId: "301",
    });
    expect(result.platformPostId).toBe("301");
    expect(result.platformPostUrl).toBe("https://x.com/tester/status/301");
  });

  it("reuses a saved Article draft on retry", async () => {
    xdk.articlePublish.mockResolvedValue({ data: { postId: "301" } });
    await publish({
      socialProviderId: "connection_x",
      content: content(article),
      providerState: { articleId: "302" },
      persistProviderState: vi.fn().mockResolvedValue(undefined),
    });
    expect(xdk.articleCreateDraft).not.toHaveBeenCalled();
    expect(xdk.articlePublish).toHaveBeenCalledTimes(1);
    expect(xdk.articlePublish).toHaveBeenCalledWith("302");
  });

  it.each([
    { ...article, articleTitle: "" },
    { ...article, quoteTweetId: "123" },
    { ...article, replyRestriction: "following" as const },
    {
      replyRestriction: "everyone" as const,
      quoteTweetId: "https://evil.test/wiz/status/123",
    },
  ])("rejects invalid settings before creating remote content: %j", async (settings) => {
    await expect(
      publish({
        socialProviderId: "connection_x",
        content: content(settings),
        persistProviderState: vi.fn().mockResolvedValue(undefined),
      })
    ).rejects.toMatchObject({ retryable: false });
    expect(xdk.create).not.toHaveBeenCalled();
    expect(xdk.articleCreateDraft).not.toHaveBeenCalled();
    expect(xdk.articlePublish).not.toHaveBeenCalled();
  });

  it("rejects Article threads, empty bodies, unsupported media and missing durable storage", async () => {
    for (const input of [
      content(article, ["One", "Two"]),
      content(article, [" "]),
      content(article),
    ]) {
      await expect(
        publish({ socialProviderId: "connection_x", content: input })
      ).rejects.toMatchObject({ retryable: false });
    }
    const input = content(article);
    input.content[0]!.media.push({
      mediaType: "VIDEO",
      url: "https://media.test/video.mp4",
    });
    await expect(
      publish({
        socialProviderId: "connection_x",
        content: input,
        persistProviderState: vi.fn().mockResolvedValue(undefined),
      })
    ).rejects.toMatchObject({ retryable: false });
    expect(xdk.articleCreateDraft).not.toHaveBeenCalled();
  });

  it("never publishes after failing to persist a newly created Article draft", async () => {
    xdk.articleCreateDraft.mockResolvedValue({ data: { id: "300" } });
    await expect(
      publish({
        socialProviderId: "connection_x",
        content: content(article),
        persistProviderState: vi
          .fn()
          .mockRejectedValue(new Error("DB unavailable")),
      })
    ).rejects.toMatchObject({ code: "AMBIGUOUS_PUBLISH", retryable: false });
    expect(xdk.articleCreateDraft).toHaveBeenCalledTimes(1);
    expect(xdk.articlePublish).not.toHaveBeenCalled();
  });

  it("returns a durably published Article without creating another post", async () => {
    const result = await publish({
      socialProviderId: "connection_x",
      content: content(article),
      providerState: { articleId: "300", articlePostId: "301" },
      persistProviderState: vi.fn().mockResolvedValue(undefined),
    });
    expect(result.platformPostId).toBe("301");
    expect(xdk.articleCreateDraft).not.toHaveBeenCalled();
    expect(xdk.articlePublish).not.toHaveBeenCalled();
  });

  it("stops automatic retries if a published Article result cannot be saved", async () => {
    xdk.articlePublish.mockResolvedValue({
      data: { postId: "301" },
    });
    await expect(
      publish({
        socialProviderId: "connection_x",
        content: content(article),
        providerState: { articleId: "300" },
        persistProviderState: vi
          .fn()
          .mockResolvedValueOnce(undefined)
          .mockRejectedValue(new Error("database unavailable")),
      })
    ).rejects.toMatchObject({ code: "AMBIGUOUS_PUBLISH", retryable: false });
    expect(xdk.articlePublish).toHaveBeenCalledTimes(1);
  });

  it("does not retry an unconfirmed Article draft creation", async () => {
    xdk.articleCreateDraft.mockRejectedValue(new Error("connection reset"));
    await expect(
      publish({
        socialProviderId: "connection_x",
        content: content(article),
        persistProviderState: vi.fn().mockResolvedValue(undefined),
      })
    ).rejects.toMatchObject({ code: "AMBIGUOUS_PUBLISH", retryable: false });
    expect(xdk.articleCreateDraft).toHaveBeenCalledTimes(1);
    expect(xdk.articlePublish).not.toHaveBeenCalled();
  });

  it("does not retry an unconfirmed Article publish", async () => {
    xdk.articlePublish.mockRejectedValue(new Error("connection reset"));
    await expect(
      publish({
        socialProviderId: "connection_x",
        content: content(article),
        providerState: { articleId: "300" },
        persistProviderState: vi.fn().mockResolvedValue(undefined),
      })
    ).rejects.toMatchObject({ code: "AMBIGUOUS_PUBLISH", retryable: false });
    expect(xdk.articlePublish).toHaveBeenCalledTimes(1);
  });
});
