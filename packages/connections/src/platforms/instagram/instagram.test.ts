import axios from "axios";
import { Cause, Effect, Exit, Layer } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";
import { apiError, invalidMedia, isConnectionError } from "../../errors";
import { canResumePublish } from "../../publish-recovery";
import { ConnectionStore } from "../../services/connection-store";
import { buildSingleContainerParams, instagramPublisher } from "./publish";
import { instagramRules } from "./rules";

const media = (mediaType: "IMAGE" | "VIDEO", url = "https://x/y.jpg") => ({
  url,
  mediaType,
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("instagramRules.validate", () => {
  it("rejects a caption over the 2200 char limit", () => {
    const result = instagramRules.validate({
      text: "a".repeat(2201),
      media: [media("IMAGE")],
    });
    expect(result.valid).toBe(false);
    expect(result.errors).toContain(
      "Caption exceeds Instagram's 2200 character limit"
    );
  });

  it("requires at least one media item", () => {
    const result = instagramRules.validate({ text: "hi", media: [] });
    expect(result.valid).toBe(false);
  });

  it("accepts mixed carousels and rejects invalid attachments", () => {
    const result = instagramRules.validate({
      text: "hi",
      media: [media("VIDEO", "https://x/v.mp4"), media("IMAGE")],
    });
    expect(result.valid).toBe(true);
    const twenty = Array.from({ length: 20 }, () => media("VIDEO"));
    expect(instagramRules.validate({ text: "", media: twenty }).valid).toBe(
      true
    );
    for (const attachments of [
      twenty,
      [{ mediaType: "DOCUMENT" as const, url: "https://x/a.pdf" }],
      [media("VIDEO", "")],
    ]) {
      expect(
        instagramRules.validate({
          text: "",
          media: [media("IMAGE"), ...attachments],
        }).valid
      ).toBe(false);
    }
  });

  it("accepts a single image", () => {
    const result = instagramRules.validate({
      text: "hi",
      media: [media("IMAGE")],
    });
    expect(result.valid).toBe(true);
    expect(result.errors).toHaveLength(0);
  });
});

describe("Instagram video container parameters", () => {
  it("preserves a zero offset and feed opt-out", () => {
    const params = buildSingleContainerParams(
      { mediaType: "VIDEO", url: "https://x/v.mp4", thumbnailTimestamp: 0 },
      "token",
      "caption",
      {
        socialProviderId: "ig",
        type: "INSTAGRAM",
        settings: {
          shareToFeed: false,
          shareToStory: false,
          trialReels: false,
          graduationStrategy: "MANUAL",
        },
      }
    );
    expect(params.get("share_to_feed")).toBe("false");
    expect(params.get("thumb_offset")).toBe("0");
  });

  it("sends an uploaded cover image instead of a timestamp", () => {
    const params = buildSingleContainerParams(
      {
        url: "https://media.test/video.mp4",
        mediaType: "VIDEO",
        thumbnailBucketUrl: "https://media.test/cover.jpg",
        thumbnailTimestamp: 12,
      },
      "token",
      "caption"
    );

    expect(params.get("cover_url")).toBe("https://media.test/cover.jpg");
    expect(params.has("thumb_offset")).toBe(false);
  });

  it("sends trial reel parameters when the toggle is enabled", () => {
    const params = buildSingleContainerParams(
      { url: "https://media.test/video.mp4", mediaType: "VIDEO" },
      "token",
      "caption",
      {
        socialProviderId: "connection_1",
        type: "INSTAGRAM",
        settings: {
          shareToFeed: true,
          shareToStory: false,
          trialReels: true,
          graduationStrategy: "SS_PERFORMANCE",
        },
      }
    );

    expect(JSON.parse(params.get("trial_params") ?? "null")).toEqual({
      graduation_strategy: "SS_PERFORMANCE",
    });
  });
});

describe("error retryable classification", () => {
  it("marks HTTP 429 / 5xx retryable and 4xx not", () => {
    expect(apiError("Instagram", 429).retryable).toBe(true);
    expect(apiError("Instagram", 503).retryable).toBe(true);
    expect(apiError("Instagram", 400).retryable).toBe(false);
    expect(invalidMedia("Instagram", "bad").retryable).toBe(false);
  });
});

describe("instagramPublisher.publish (Effect DI)", () => {
  it("fails with PROFILE_NOT_FOUND when the provider has no token", async () => {
    // Stub the connection store so no network is touched.
    const StubStore = Layer.succeed(ConnectionStore, {
      getSocialProviderWithDecryptedTokens: () => Effect.succeed(null),
      updateSocialProvider: () => Effect.void,
    });

    const exit = await Effect.runPromiseExit(
      instagramPublisher
        .publish({
          socialProviderId: "sp_1",
          content: {
            postId: "post_1",
            socialProviderId: "sp_1",
            content: [
              {
                order: 0,
                name: "c",
                text: "hi",
                media: [media("IMAGE")],
                tags: [],
              },
            ],
          },
        })
        .pipe(Effect.provide(StubStore))
    );

    expect(Exit.isFailure(exit)).toBe(true);
    if (Exit.isFailure(exit)) {
      const error = Cause.findErrorOption(exit.cause);
      expect(error._tag).toBe("Some");
      if (error._tag === "Some") {
        expect(isConnectionError(error.value)).toBe(true);
        expect(error.value.code).toBe("PROFILE_NOT_FOUND");
      }
    }
  });

  const Store = Layer.succeed(ConnectionStore, {
    getSocialProviderWithDecryptedTokens: () =>
      Effect.succeed({
        _id: "connection_ig",
        socialType: "INSTAGRAM" as const,
        accessToken: "access",
        profileId: "profile_1",
      }),
    updateSocialProvider: () => Effect.void,
  });
  it.each([
    "provider",
    "connection",
    "settings",
    "content",
    "segments",
  ])("rejects mismatched Instagram %s before upload", async (change) => {
    const post = vi
      .spyOn(axios, "post")
      .mockRejectedValue(new Error("unexpected upload"));
    const store = Layer.succeed(ConnectionStore, {
      getSocialProviderWithDecryptedTokens: () =>
        Effect.succeed({
          _id: change === "connection" ? "other" : "connection_ig",
          socialType:
            change === "provider"
              ? ("FACEBOOK" as const)
              : ("INSTAGRAM" as const),
          accessToken: "access",
          profileId: "profile_1",
        }),
      updateSocialProvider: () => Effect.void,
    });
    const segment = {
      order: 0,
      name: "Image",
      text: "caption",
      tags: [],
      media: [media("IMAGE")],
    };
    const failure = await Effect.runPromise(
      instagramPublisher
        .publish({
          socialProviderId: "connection_ig",
          content: {
            postId: "post",
            socialProviderId: change === "content" ? "other" : "connection_ig",
            providerSettings: {
              type: "INSTAGRAM",
              socialProviderId:
                change === "settings" ? "other" : "connection_ig",
              settings: {
                shareToFeed: true,
                trialReels: false,
                graduationStrategy: "MANUAL",
                shareToStory: false,
              },
            },
            content:
              change === "segments"
                ? [segment, { ...segment, order: 1 }]
                : [segment],
          },
        })
        .pipe(Effect.provide(store), Effect.flip)
    );
    expect(post).not.toHaveBeenCalled();
    expect(failure.code).toBe(
      change === "segments" ? "INVALID_MEDIA" : "PROFILE_NOT_FOUND"
    );
  });

  const delivery = (
    state: Record<string, unknown>,
    save: (state: Record<string, unknown>) => Promise<void>,
    carousel = false
  ) =>
    instagramPublisher
      .publish({
        socialProviderId: "connection_ig",
        providerState: state,
        persistProviderState: save,
        content: {
          postId: "post",
          socialProviderId: "connection_ig",
          content: [
            {
              order: 0,
              name: "media",
              text: "caption",
              tags: [],
              media: carousel
                ? [media("VIDEO"), media("IMAGE")]
                : [media("VIDEO")],
            },
          ],
        },
      })
      .pipe(Effect.provide(Store));

  it("resumes a processed container and restores a published receipt without another write", async () => {
    const post = vi
      .spyOn(axios, "post")
      .mockResolvedValueOnce({ data: { id: "container" } })
      .mockResolvedValueOnce({ data: { id: "final" } });
    const get = vi
      .spyOn(axios, "get")
      .mockRejectedValueOnce(new Error("connection interrupted"))
      .mockResolvedValueOnce({ data: { status_code: "FINISHED" } })
      .mockRejectedValue(new Error("no permalink"));
    const saved: Record<string, unknown>[] = [];
    const save = async (state: Record<string, unknown>) => {
      saved.push(state);
    };
    await Effect.runPromise(delivery({}, save).pipe(Effect.flip));
    expect(saved).toHaveLength(1);
    expect(canResumePublish("INSTAGRAM", saved[0], "expired-lease")).toBe(true);
    expect(
      (await Effect.runPromise(delivery(saved[0], save))).platformPostId
    ).toBe("final");
    expect(canResumePublish("INSTAGRAM", saved.at(-2), "expired-lease")).toBe(
      false
    );
    expect(canResumePublish("INSTAGRAM", saved.at(-1), "expired-lease")).toBe(
      true
    );
    expect(
      (await Effect.runPromise(delivery(saved.at(-1)!, save))).platformPostId
    ).toBe("final");
    expect(post).toHaveBeenCalledTimes(2);
    expect(get.mock.calls.at(-1)?.[0]).toContain("/final");
    expect(JSON.stringify(saved)).not.toContain("access");
  });

  it("yields during carousel video and parent processing without recreating children", async () => {
    const post = vi
      .spyOn(axios, "post")
      .mockResolvedValueOnce({ data: { id: "child_a" } })
      .mockResolvedValueOnce({ data: { id: "child_b" } })
      .mockResolvedValueOnce({ data: { id: "parent" } })
      .mockResolvedValueOnce({ data: { id: "posted" } });
    const pending = { data: { status_code: "IN_PROGRESS" } };
    const ready = { data: { status_code: "FINISHED" } };
    vi.spyOn(axios, "get")
      .mockResolvedValueOnce(pending)
      .mockResolvedValueOnce(ready)
      .mockResolvedValueOnce(pending)
      .mockResolvedValue(ready);
    let state: Record<string, unknown> = {};
    const run = () =>
      delivery(
        state,
        async (next) => {
          state = next;
        },
        true
      );
    for (const count of [2, 3]) {
      expect(await Effect.runPromise(run().pipe(Effect.flip))).toMatchObject({
        code: "PUBLISH_CONTINUATION",
      });
      expect(post).toHaveBeenCalledTimes(count);
      expect(canResumePublish("INSTAGRAM", state, "expired-lease")).toBe(true);
    }
    expect((await Effect.runPromise(run())).platformPostId).toBe("posted");
    expect(post).toHaveBeenCalledTimes(4);
    expect(new URL(post.mock.calls[2][0]).searchParams.get("children")).toBe(
      "child_a,child_b"
    );
  });

  it("returns a confirmed ID immediately when persisting it fails", async () => {
    const get = vi
      .spyOn(axios, "get")
      .mockResolvedValue({ data: { status_code: "FINISHED" } });
    const post = vi
      .spyOn(axios, "post")
      .mockResolvedValueOnce({ data: { id: "container" } })
      .mockResolvedValueOnce({ data: { id: "final" } });
    let last: Record<string, unknown> = {};
    const result = await Effect.runPromise(
      delivery({}, async (next) => {
        if (next.stage === "instagram_published") {
          throw new Error("write failed");
        }
        last = next;
      })
    );
    expect(result).toMatchObject({
      platformPostId: "final",
      platformPostUrl: "",
    });
    expect(post).toHaveBeenCalledTimes(2);
    expect(get).toHaveBeenCalledTimes(1);
    expect(canResumePublish("INSTAGRAM", last, "expired-lease")).toBe(false);
  });

  it.each([
    { status_code: "PUBLISHED", id: "container" },
    { status_code: "FINISHED", id: "different" },
    { status_code: "EXPIRED", id: "container" },
    { status_code: "IN_PROGRESS", id: "container" },
  ])("never submits on an unsafe or exhausted last poll %j", async (status) => {
    const post = vi
      .spyOn(axios, "post")
      .mockRejectedValue(new Error("unexpected publish"));
    vi.spyOn(axios, "get").mockResolvedValue({ data: status });
    const error = await Effect.runPromise(
      delivery(
        {
          stage: "instagram_processing",
          containerId: "container",
          postId: "post",
          connectionId: "connection_ig",
          profileId: "profile_1",
          polls: 59,
        },
        async () => undefined
      ).pipe(Effect.flip)
    );
    expect(error.retryable).toBe(false);
    expect(post).not.toHaveBeenCalled();
  });

  it("blocks re-entry after a lost acknowledgement or failed pre-publish save", async () => {
    const post = vi
      .spyOn(axios, "post")
      .mockResolvedValueOnce({ data: { id: "container" } })
      .mockRejectedValue(new Error("lost response"));
    vi.spyOn(axios, "get").mockResolvedValue({
      data: { status_code: "FINISHED" },
    });
    let state: Record<string, unknown> = {};
    const save = async (next: Record<string, unknown>) => {
      state = next;
    };
    const fail = async (next: Record<string, unknown>) => {
      if (Object.keys(state).length) {
        throw new Error("lease lost");
      }
      await save(next);
    };
    await Effect.runPromise(delivery({}, fail).pipe(Effect.flip));
    expect(post).toHaveBeenCalledTimes(1);
    for (const candidate of [
      { ...state, connectionId: "other" },
      { ...state, profileId: "other" },
      { ...state, postId: "other" },
      { ...state, containerId: "../wrong" },
      { ...state, polls: 60 },
    ]) {
      expect(
        await Effect.runPromise(delivery(candidate, save).pipe(Effect.flip))
      ).toMatchObject({ code: "AMBIGUOUS_PUBLISH" });
    }
    expect(post).toHaveBeenCalledTimes(1);
    for (let i = 0; i < 2; i++) {
      expect(
        await Effect.runPromise(delivery(state, save).pipe(Effect.flip))
      ).toMatchObject({ code: "AMBIGUOUS_PUBLISH" });
      expect(canResumePublish("INSTAGRAM", state, "retryable-error")).toBe(
        false
      );
      expect(post).toHaveBeenCalledTimes(2);
    }
  });

  const publishSingle = (
    kind: "IMAGE" | "VIDEO",
    { shareToFeed = false, trialReels = false } = {}
  ) =>
    instagramPublisher
      .publish({
        socialProviderId: "connection_ig",
        content: {
          postId: "story",
          socialProviderId: "connection_ig",
          providerSettings: {
            type: "INSTAGRAM",
            socialProviderId: "connection_ig",
            settings: {
              shareToStory: !trialReels,
              shareToFeed,
              trialReels,
              graduationStrategy: "MANUAL",
            },
          },
          content: [
            {
              order: 0,
              name: "Story",
              text: "",
              tags: [],
              media: [media(kind)],
            },
          ],
        },
      })
      .pipe(Effect.provide(Store));
  it.each([
    "IMAGE",
    "VIDEO",
  ] as const)("publishes a %s Story with no feed fields", async (kind) => {
    const post = vi
      .spyOn(axios, "post")
      .mockResolvedValueOnce({ data: { id: "story_container" } })
      .mockResolvedValueOnce({ data: { id: "story_id" } });
    vi.spyOn(axios, "get").mockResolvedValue({
      data: { status_code: "FINISHED", account_type: "BUSINESS" },
    });
    const result = await Effect.runPromise(publishSingle(kind));
    const params = new URL(post.mock.calls[0][0]).searchParams;
    expect(params.get("media_type")).toBe("STORIES");
    expect(params.has(kind === "IMAGE" ? "image_url" : "video_url")).toBe(true);
    expect(params.has("caption")).toBe(false);
    expect(params.has("share_to_feed")).toBe(false);
    expect(result.platformPostId).toBe("story_id");
  });
  it("stops before upload if the account cannot publish Stories", async () => {
    const post = vi
      .spyOn(axios, "post")
      .mockRejectedValue(new Error("unexpected"));
    vi.spyOn(axios, "get").mockResolvedValue({
      data: { account_type: "MEDIA_CREATOR" },
    });
    const error = await Effect.runPromise(
      publishSingle("VIDEO").pipe(Effect.flip)
    );
    expect(error.retryable).toBe(false);
    expect(post).not.toHaveBeenCalled();
  });
  it("never posts an image to the feed as a Trial Reel", async () => {
    const post = vi
      .spyOn(axios, "post")
      .mockRejectedValue(new Error("unexpected"));
    const error = await Effect.runPromise(
      publishSingle("IMAGE", { shareToFeed: true, trialReels: true }).pipe(
        Effect.flip
      )
    );
    expect(post).not.toHaveBeenCalled();
    expect(error.retryable).toBe(false);
  });
  it("rejects simultaneous feed and Story destinations before uploading", async () => {
    const post = vi
      .spyOn(axios, "post")
      .mockRejectedValue(new Error("unexpected"));
    const error = await Effect.runPromise(
      publishSingle("IMAGE", { shareToFeed: true }).pipe(Effect.flip)
    );
    expect(post).not.toHaveBeenCalled();
    expect(error.retryable).toBe(false);
  });
  it.each([
    { status: "ERROR", code: "MEDIA_PROCESSING_FAILED", calls: 2 },
    { status: "FINISHED", code: "AMBIGUOUS_PUBLISH", calls: 4 },
  ])("stops safely on $code", async ({ status, code, calls }) => {
    const post = vi
      .spyOn(axios, "post")
      .mockResolvedValueOnce({ data: { id: "video" } })
      .mockResolvedValueOnce({ data: { id: "image" } })
      .mockResolvedValueOnce({ data: { id: "parent" } })
      .mockResolvedValueOnce({ data: {} });
    vi.spyOn(axios, "get").mockResolvedValue({ data: { status_code: status } });
    const result = await Effect.runPromise(
      instagramPublisher
        .publish({
          socialProviderId: "connection_ig",
          content: {
            postId: "post",
            socialProviderId: "connection_ig",
            content: [
              {
                order: 0,
                name: "test",
                text: "caption",
                tags: [],
                media: [media("VIDEO"), media("IMAGE")],
              },
            ],
          },
        })
        .pipe(Effect.provide(Store), Effect.flip)
    );
    expect(result).toMatchObject({ code, retryable: false });
    expect(post).toHaveBeenCalledTimes(calls);
  });
  it.each([
    {
      name: "single image",
      media: [media("IMAGE", "https://media.test/photo.jpg")],
      expectedType: "image_url",
    },
    {
      name: "reel",
      media: [media("VIDEO", "https://media.test/reel.mp4")],
      expectedType: "media_type=REELS",
    },
  ])("publishes a $name through container processing", async (fixture) => {
    const post = vi
      .spyOn(axios, "post")
      .mockResolvedValueOnce({ data: { id: "container_1" } })
      .mockResolvedValueOnce({ data: { id: "media_1" } });
    vi.spyOn(axios, "get")
      .mockResolvedValueOnce({ data: { status_code: "FINISHED" } })
      .mockResolvedValueOnce({
        data: { permalink: "https://instagram.test/p/media_1" },
      });

    const result = await Effect.runPromise(
      instagramPublisher
        .publish({
          socialProviderId: "connection_ig",
          content: {
            postId: "post_ig",
            socialProviderId: "connection_ig",
            content: [
              {
                order: 0,
                name: fixture.name,
                text: "Instagram test",
                tags: [],
                media: fixture.media,
              },
            ],
          },
        })
        .pipe(Effect.provide(Store))
    );

    expect(post.mock.calls[0]?.[0]).toContain(
      "https://graph.instagram.com/v26.0/profile_1/media?"
    );
    expect(post.mock.calls[0]?.[0]).toContain(fixture.expectedType);
    expect(post.mock.calls[1]?.[0]).toContain(
      "https://graph.instagram.com/v26.0/profile_1/media_publish?"
    );
    expect(result.platformPostId).toBe("media_1");
  });

  it.each([
    "IMAGE",
    "VIDEO",
  ] as const)("preserves a %s followed by a photo when permalink lookup fails", async (kind) => {
    const post = vi.spyOn(axios, "post").mockImplementation(async (url) => {
      const params = new URL(url).searchParams;
      if (params.has("children")) {
        expect(params.get("children")).toBe("first,second");
        if (kind === "VIDEO") {
          expect(get.mock.calls[0]?.[0]).toContain("/first");
        }
        return { data: { id: "parent" } };
      }
      if (params.has("creation_id")) {
        return { data: { id: "published" } };
      }
      return { data: { id: params.has("alt_text") ? "second" : "first" } };
    });
    const get = vi.spyOn(axios, "get").mockImplementation(async (url) => {
      if (url.endsWith("/published")) {
        throw new Error("unavailable");
      }
      return { data: { status_code: "FINISHED" } };
    });
    const result = await Effect.runPromise(
      instagramPublisher
        .publish({
          socialProviderId: "connection_ig",
          content: {
            postId: "post",
            socialProviderId: "connection_ig",
            content: [
              {
                order: 0,
                name: "test",
                text: "caption",
                tags: [],
                media: [
                  media(kind, "https://x/first"),
                  { ...media("IMAGE"), altText: "Second photo" },
                ],
              },
            ],
          },
        })
        .pipe(Effect.provide(Store))
    );
    expect(result.platformPostId).toBe("published");
    expect(post).toHaveBeenCalledTimes(4);
    expect(post.mock.calls[0]?.[0]).toContain(
      kind === "VIDEO" ? "media_type=VIDEO" : "image_url"
    );
    expect(post.mock.calls[1]?.[0]).toContain("alt_text=Second+photo");
  });
});
