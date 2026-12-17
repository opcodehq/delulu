import axios from "axios";
import { Effect, Layer } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ConnectionStore } from "../../services/connection-store";
import {
  buildTikTokCommercialFields,
  buildTikTokPhotoPost,
  buildTikTokVideoPost,
  classifyTikTokFailReason,
  classifyTikTokInitError,
  tiktokPublisher,
} from "./publish";
import { tiktokRules } from "./rules";
import { tiktokSettings } from "./settings";

const media = (mediaType: "IMAGE" | "VIDEO", name: string) => ({
  mediaType,
  url: `https://media.example.test/${name}`,
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("TikTok photo publishing contract", () => {
  it("builds a Direct Post photo-carousel request", () => {
    expect(
      buildTikTokPhotoPost(
        [
          "https://media.example.test/one.jpg",
          "https://media.example.test/two.jpg",
        ],
        { title: "Carousel title", caption: "Carousel caption" },
        {
          privacy: "SELF_ONLY",
          allowComments: false,
          allowDuet: true,
          allowStitch: true,
          promotionContent: "NONE",
        }
      )
    ).toEqual({
      media_type: "PHOTO",
      post_mode: "DIRECT_POST",
      post_info: {
        title: "Carousel title",
        description: "Carousel caption",
        privacy_level: "SELF_ONLY",
        disable_comment: true,
        auto_add_music: true,
        brand_organic_toggle: false,
        brand_content_toggle: false,
      },
      source_info: {
        source: "PULL_FROM_URL",
        photo_images: [
          "https://media.example.test/one.jpg",
          "https://media.example.test/two.jpg",
        ],
        photo_cover_index: 0,
      },
    });
  });

  it("maps commercial disclosures to TikTok's current field names", () => {
    expect(buildTikTokCommercialFields("SELF")).toEqual({
      brand_organic_toggle: true,
      brand_content_toggle: false,
    });
    expect(buildTikTokCommercialFields("PAID")).toEqual({
      brand_organic_toggle: false,
      brand_content_toggle: true,
    });
    expect(buildTikTokCommercialFields("BOTH")).toEqual({
      brand_organic_toggle: true,
      brand_content_toggle: true,
    });
  });

  it("publishes a persisted photo carousel with the current token", async () => {
    const update = vi.fn(() => Effect.void);
    const Store = Layer.succeed(ConnectionStore, {
      getSocialProviderWithDecryptedTokens: () =>
        Effect.succeed({
          _id: "connection_tiktok",
          socialType: "TIKTOK" as const,
          accessToken: "current-access-token",
          refreshToken: "current-refresh-token",
          expiresIn: Date.now() + 12 * 60 * 60 * 1000,
          profileId: "creator_1",
          username: "creator",
        }),
      updateSocialProvider: update,
    });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            data: {
              creator_username: "creator",
              privacy_level_options: ["SELF_ONLY"],
              max_video_post_duration_sec: 600,
            },
            error: { code: "ok" },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )
      )
    );
    const post = vi
      .spyOn(axios, "post")
      .mockResolvedValueOnce({ data: { data: { publish_id: "publish_1" } } })
      .mockResolvedValueOnce({
        data: { data: { status: "PUBLISH_COMPLETE" } },
      });
    const persistProviderState = vi.fn().mockResolvedValue(undefined);

    const result = await Effect.runPromise(
      tiktokPublisher
        .publish({
          socialProviderId: "connection_tiktok",
          persistProviderState,
          content: {
            postId: "post_1",
            socialProviderId: "connection_tiktok",
            content: [
              {
                order: 0,
                name: "Carousel",
                text: "Carousel title",
                tags: [],
                media: [media("IMAGE", "one.jpg"), media("IMAGE", "two.jpg")],
              },
            ],
            providerSettings: {
              socialProviderId: "connection_tiktok",
              type: "TIKTOK",
              settings: {
                privacy: "SELF_ONLY",
                allowComments: false,
                allowDuet: false,
                allowStitch: false,
                promotionContent: "NONE",
              },
            },
          },
        })
        .pipe(Effect.provide(Store))
    );

    expect(result.platformPostId).toBe("publish_1");
    // The caption is the description; no title is invented from it.
    expect(
      (post.mock.calls[0]?.[1] as { post_info: Record<string, unknown> })
        .post_info
    ).toMatchObject({ description: "Carousel title" });
    expect(
      (post.mock.calls[0]?.[1] as { post_info: Record<string, unknown> })
        .post_info.title
    ).toBeUndefined();
    expect(persistProviderState).toHaveBeenNthCalledWith(1, {
      tiktokStatus: "INITIATED",
      tiktokPublishId: "publish_1",
      tiktokTarget: { ...videoTarget, postId: "post_1" },
    });
    expect(persistProviderState).toHaveBeenCalledWith({
      tiktokStatus: "PUBLISH_COMPLETE",
      tiktokPublishId: "publish_1",
      tiktokTarget: { ...videoTarget, postId: "post_1" },
    });
    expect(update).not.toHaveBeenCalled();
  });

  it("resumes status polling from a durably initiated publish", async () => {
    const Store = Layer.succeed(ConnectionStore, {
      getSocialProviderWithDecryptedTokens: () =>
        Effect.succeed({
          _id: "connection_tiktok",
          socialType: "TIKTOK" as const,
          accessToken: "current-access-token",
          expiresIn: Date.now() + 12 * 60 * 60 * 1000,
          profileId: "creator_1",
          username: "creator",
        }),
      updateSocialProvider: () => Effect.void,
    });
    const post = vi.spyOn(axios, "post").mockResolvedValueOnce({
      data: { data: { status: "PUBLISH_COMPLETE" } },
    });
    const persistProviderState = vi.fn().mockResolvedValue(undefined);

    const result = await Effect.runPromise(
      tiktokPublisher
        .publish({
          socialProviderId: "connection_tiktok",
          providerState: {
            tiktokStatus: "INITIATED",
            tiktokPublishId: "publish_existing",
          },
          persistProviderState,
          content: {
            postId: "post_resume",
            socialProviderId: "connection_tiktok",
            content: [
              {
                order: 0,
                name: "Carousel",
                text: "Resume carousel",
                tags: [],
                media: [media("IMAGE", "one.jpg")],
              },
            ],
            providerSettings: {
              socialProviderId: "connection_tiktok",
              type: "TIKTOK",
              settings: {
                privacy: "SELF_ONLY",
                allowComments: false,
                allowDuet: false,
                allowStitch: false,
                promotionContent: "NONE",
              },
            },
          },
        })
        .pipe(Effect.provide(Store))
    );

    expect(result.platformPostId).toBe("publish_existing");
    expect(post).toHaveBeenCalledTimes(1);
    expect(post.mock.calls[0]?.[0]).toContain("status/fetch");
    expect(persistProviderState).toHaveBeenCalledWith({
      tiktokStatus: "PUBLISH_COMPLETE",
      tiktokPublishId: "publish_existing",
      tiktokTarget: { ...videoTarget, postId: "post_resume" },
    });
  });
});

describe("TikTok creator limits", () => {
  it("rejects interaction flags disabled by the creator account", async () => {
    const Store = Layer.succeed(ConnectionStore, {
      getSocialProviderWithDecryptedTokens: () =>
        Effect.succeed({
          _id: "connection_tiktok",
          socialType: "TIKTOK" as const,
          accessToken: "current-access-token",
          profileId: "creator_1",
        }),
      updateSocialProvider: () => Effect.void,
    });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            data: {
              creator_username: "creator",
              privacy_level_options: ["SELF_ONLY"],
              duet_disabled: true,
              stitch_disabled: true,
              max_video_post_duration_sec: 60,
            },
            error: { code: "ok" },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )
      )
    );
    const post = vi.spyOn(axios, "post");

    await expect(
      Effect.runPromise(
        tiktokPublisher
          .publish({
            socialProviderId: "connection_tiktok",
            content: {
              postId: "post_1",
              socialProviderId: "connection_tiktok",
              content: [
                {
                  order: 0,
                  name: "Video",
                  text: "Creator restriction",
                  tags: [],
                  media: [media("VIDEO", "clip.mp4")],
                },
              ],
              providerSettings: {
                socialProviderId: "connection_tiktok",
                type: "TIKTOK",
                settings: {
                  privacy: "SELF_ONLY",
                  allowComments: false,
                  allowDuet: true,
                  allowStitch: true,
                  promotionContent: "NONE",
                },
              },
            },
          })
          .pipe(Effect.provide(Store))
      )
    ).rejects.toMatchObject({ code: "PUBLISH_REJECTED" });
    expect(post).not.toHaveBeenCalled();
  });

  it("rejects a video longer than the creator's current maximum", async () => {
    const Store = Layer.succeed(ConnectionStore, {
      getSocialProviderWithDecryptedTokens: () =>
        Effect.succeed({
          _id: "connection_tiktok",
          socialType: "TIKTOK" as const,
          accessToken: "current-access-token",
          profileId: "creator_1",
          username: "creator",
        }),
      updateSocialProvider: () => Effect.void,
    });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            data: {
              creator_username: "creator",
              privacy_level_options: ["SELF_ONLY"],
              max_video_post_duration_sec: 60,
            },
            error: { code: "ok" },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )
      )
    );
    const post = vi.spyOn(axios, "post");

    await expect(
      Effect.runPromise(
        tiktokPublisher
          .publish({
            socialProviderId: "connection_tiktok",
            content: {
              postId: "post_1",
              socialProviderId: "connection_tiktok",
              content: [
                {
                  order: 0,
                  name: "Video",
                  text: "Too long",
                  tags: [],
                  media: [
                    {
                      ...media("VIDEO", "long.mp4"),
                      durationSeconds: 61,
                    },
                  ],
                },
              ],
              providerSettings: {
                socialProviderId: "connection_tiktok",
                type: "TIKTOK",
                settings: {
                  privacy: "SELF_ONLY",
                  allowComments: false,
                  allowDuet: false,
                  allowStitch: false,
                  promotionContent: "NONE",
                },
              },
            },
          })
          .pipe(Effect.provide(Store))
      )
    ).rejects.toMatchObject({ code: "INVALID_MEDIA" });
    expect(post).not.toHaveBeenCalled();
  });
});

describe("TikTok publishing capabilities", () => {
  it("accepts a photo carousel", () => {
    const result = tiktokRules.validate({
      text: "A photo carousel",
      media: [media("IMAGE", "one.jpg"), media("IMAGE", "two.jpg")],
    });

    expect(result).toEqual({ valid: true, errors: [] });
  });

  it("accepts a single video", () => {
    const result = tiktokRules.validate({
      text: "A video",
      media: [media("VIDEO", "clip.mp4")],
    });

    expect(result).toEqual({ valid: true, errors: [] });
  });

  it("rejects mixed photos and video", () => {
    const result = tiktokRules.validate({
      text: "Mixed media",
      media: [media("IMAGE", "one.jpg"), media("VIDEO", "clip.mp4")],
    });

    expect(result.valid).toBe(false);
    expect(result.errors).toContain(
      "TikTok does not support mixing photos and video"
    );
  });
});

const settings = (overrides: Record<string, unknown> = {}) => ({
  privacy: "SELF_ONLY" as const,
  allowComments: false,
  allowDuet: false,
  allowStitch: false,
  promotionContent: "NONE" as const,
  ...overrides,
});

const creatorStore = () => {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          data: {
            creator_username: "creator",
            privacy_level_options: ["SELF_ONLY", "PUBLIC_TO_EVERYONE"],
            max_video_post_duration_sec: 600,
          },
          error: { code: "ok" },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    )
  );
  return Layer.succeed(ConnectionStore, {
    getSocialProviderWithDecryptedTokens: () =>
      Effect.succeed({
        _id: "connection_tiktok",
        socialType: "TIKTOK" as const,
        accessToken: "current-access-token",
        expiresIn: Date.now() + 12 * 60 * 60 * 1000,
        profileId: "creator_1",
        username: "creator",
      }),
    updateSocialProvider: () => Effect.void,
  });
};

const videoTarget = {
  postId: "post_video",
  connectionId: "connection_tiktok",
  profileId: "creator_1",
  privacy: "SELF_ONLY",
};
const publishVideo = (
  options: {
    store?: ReturnType<typeof creatorStore>;
    text?: string;
    media?: ReturnType<typeof media>[];
    providerState?: Record<string, unknown>;
    persistProviderState?: (state: Record<string, unknown>) => Promise<void>;
    overrides?: Record<string, unknown>;
  } = {}
) =>
  Effect.runPromise(
    tiktokPublisher
      .publish({
        socialProviderId: "connection_tiktok",
        providerState: options.providerState,
        persistProviderState:
          options.persistProviderState ?? vi.fn().mockResolvedValue(undefined),
        content: {
          postId: "post_video",
          socialProviderId: "connection_tiktok",
          content: [
            {
              order: 0,
              name: "Video",
              text: options.text ?? "Video caption",
              tags: [],
              media: options.media ?? [media("VIDEO", "clip.mp4")],
            },
          ],
          providerSettings: {
            socialProviderId: "connection_tiktok",
            type: "TIKTOK",
            settings: settings(options.overrides),
          },
        },
      })
      .pipe(Effect.provide(options.store ?? creatorStore()))
  );

describe("TikTok initialization", () => {
  it.each([
    [media("VIDEO", "clip.mp4"), media("IMAGE", "second.jpg")],
    [media("VIDEO", "clip.mp4"), media("VIDEO", "second.mp4")],
    [media("IMAGE", "first.jpg"), { mediaType: "IMAGE" as const, url: " " }],
  ])("rejects the whole selection instead of publishing a subset %#", async (first, second) => {
    const post = vi
      .spyOn(axios, "post")
      .mockRejectedValue(new Error("Unexpected init"));
    await expect(
      publishVideo({ media: [first, second] })
    ).rejects.toMatchObject({ code: "INVALID_MEDIA" });
    expect(post).not.toHaveBeenCalled();
  });
  it("rejects paid partnerships with a private audience before initialization", async () => {
    const post = vi
      .spyOn(axios, "post")
      .mockRejectedValue(new Error("Unexpected init"));
    await expect(
      publishVideo({ overrides: { promotionContent: "PAID" } })
    ).rejects.toMatchObject({ code: "PUBLISH_REJECTED" });
    expect(post).not.toHaveBeenCalled();
  });
  it("returns an existing private receipt even after media is unavailable", async () => {
    const post = vi
      .spyOn(axios, "post")
      .mockRejectedValue(new Error("Unexpected init"));
    const result = await publishVideo({
      media: [],
      providerState: {
        tiktokTarget: videoTarget,
        tiktokStatus: "PUBLISH_COMPLETE",
        tiktokPublishId: "existing",
      },
    });
    expect(result.postId).toBe(videoTarget.postId);
    expect(post).not.toHaveBeenCalled();
  });
});

describe("TikTok video request contract", () => {
  it("sends the whole caption and AI-generated disclosure without inventing a cover", () => {
    const caption = "c".repeat(2200);
    const body = buildTikTokVideoPost(
      "https://media.example.test/clip.mp4",
      caption,
      {},
      settings({ allowComments: true, isAigc: true, promotionContent: "PAID" })
    );
    expect(body.post_info).toEqual({
      title: caption,
      privacy_level: "SELF_ONLY",
      disable_duet: true,
      disable_comment: false,
      disable_stitch: true,
      brand_organic_toggle: false,
      brand_content_toggle: true,
      is_aigc: true,
    });
  });

  it("omits an empty caption and keeps a zero-second cover frame", () => {
    const body = buildTikTokVideoPost(
      "https://media.example.test/clip.mp4",
      "",
      { thumbnailTimestamp: 0 },
      settings()
    );
    expect(body.post_info).not.toHaveProperty("title");
    expect(body.post_info).not.toHaveProperty("is_aigc");
    expect(body.post_info.video_cover_timestamp_ms).toBe(0);
  });

  it("places photo AI disclosure at the top level of the request", () => {
    const body = buildTikTokPhotoPost(
      ["https://media.example.test/one.jpg"],
      { caption: "Caption" },
      settings({ isAigc: true })
    );
    expect(body.is_aigc).toBe(true);
    expect(body.post_info).not.toHaveProperty("is_aigc");
    expect(body.post_info).not.toHaveProperty("title");
  });
});

describe("TikTok outcome classification", () => {
  it.each([
    ["7361234567890123456", "7361234567890123456"],
    ['"7361234567890123457"', "7361234567890123457"],
    ["123", "123"],
  ])("preserves the exact TikTok receipt %s through HTTP decoding and replay", async (encoded, expected) => {
    const persistProviderState = vi.fn().mockResolvedValue(undefined);
    const post = vi
      .spyOn(axios, "post")
      .mockImplementation((url, body, options) =>
        axios.request({
          ...options,
          url,
          method: "POST",
          data: body,
          adapter: async (config) => ({
            config,
            headers: { "content-type": "application/json" },
            status: 200,
            statusText: "OK",
            data: `{"data":{"status":"PUBLISH_COMPLETE","publicaly_available_post_id":[${encoded}]}}`,
          }),
        })
      );
    const result = await publishVideo({
      overrides: { privacy: "PUBLIC_TO_EVERYONE" },
      providerState: { tiktokStatus: "INITIATED", tiktokPublishId: "existing" },
      persistProviderState,
    });
    expect(result.platformPostId).toBe(expected);
    expect(result.platformPostUrl).toBe(
      `https://www.tiktok.com/@creator/video/${expected}`
    );
    const saved = persistProviderState.mock.lastCall?.[0];
    expect(saved).toEqual({
      tiktokStatus: "PUBLISH_COMPLETE",
      tiktokPublishId: "existing",
      tiktokPublicPostId: expected,
      tiktokTarget: { ...videoTarget, privacy: "PUBLIC_TO_EVERYONE" },
    });
    expect(
      (
        await publishVideo({
          providerState: saved,
          overrides: { privacy: "PUBLIC_TO_EVERYONE" },
        })
      ).platformPostId
    ).toBe(expected);
    expect(post).toHaveBeenCalledTimes(1);
  });

  it.each(
    [
      ["123", "456"],
      ["../other"],
      [Number.MAX_SAFE_INTEGER + 1],
      ["0"],
      ["123.4"],
      ["1e12"],
      [{}],
    ].map((ids) => ({ ids }))
  )("never saves an unusable post identity $ids", async ({ ids }) => {
    const persistProviderState = vi.fn().mockResolvedValue(undefined);
    vi.spyOn(axios, "post").mockResolvedValue({
      data: {
        data: { status: "PUBLISH_COMPLETE", publicaly_available_post_id: ids },
      },
    });
    await expect(
      publishVideo({
        providerState: {
          tiktokStatus: "INITIATED",
          tiktokPublishId: "existing",
        },
        persistProviderState,
      })
    ).rejects.toMatchObject({ code: "AMBIGUOUS_PUBLISH" });
    expect(persistProviderState).not.toHaveBeenCalled();
  });

  it.each([
    {
      data: {
        status: "FAILED",
        fail_reason: "internal",
        publicaly_available_post_id: ["123"],
      },
    },
    {
      data: {
        status: "SEND_TO_USER_INBOX",
        publicaly_available_post_id: ["123"],
      },
    },
    { data: { status: "PUBLISH_COMPLETE", fail_reason: "internal" } },
    {
      data: {
        status: "PUBLISH_COMPLETE",
        publicaly_available_post_id: ["123"],
      },
      error: { code: "internal_error" },
    },
    { data: { status: "FAILED", fail_reason: 123 } },
  ])("does not save contradictory status evidence %j", async (data) => {
    const persistProviderState = vi.fn().mockResolvedValue(undefined);
    vi.spyOn(axios, "post").mockResolvedValueOnce({ data });
    await expect(
      publishVideo({
        providerState: {
          tiktokPublishId: "existing",
          tiktokStatus: "INITIATED",
          tiktokTarget: videoTarget,
        },
        persistProviderState,
      })
    ).rejects.toMatchObject({ code: "AMBIGUOUS_PUBLISH" });
    expect(persistProviderState).not.toHaveBeenCalled();
  });
  it("does not trust a publish ID returned with an error", async () => {
    const post = vi
      .spyOn(axios, "post")
      .mockResolvedValueOnce({
        data: {
          data: { publish_id: "conflicting" },
          error: { code: "internal_error" },
        },
      })
      .mockResolvedValueOnce({
        data: { data: { status: "PUBLISH_COMPLETE" } },
      });
    const persistProviderState = vi.fn().mockResolvedValue(undefined);
    await expect(publishVideo({ persistProviderState })).rejects.toMatchObject({
      code: "AMBIGUOUS_PUBLISH",
    });
    expect(persistProviderState).not.toHaveBeenCalled();
    expect(post).toHaveBeenCalledTimes(1);
  });
  it("classifies documented init rejections as definite failures", () => {
    const rejection = (status: number, code: string) => ({
      response: { status, data: { error: { code, message: code } } },
    });
    expect(
      classifyTikTokInitError(rejection(403, "privacy_level_option_mismatch"))
    ).toMatchObject({ code: "PUBLISH_REJECTED", retryable: false });
    expect(
      classifyTikTokInitError(
        rejection(403, "unaudited_client_can_only_post_to_private_accounts")
      )
    ).toMatchObject({ code: "PUBLISH_REJECTED" });
    expect(
      classifyTikTokInitError(rejection(401, "access_token_invalid"))
    ).toMatchObject({ code: "TOKEN_EXPIRED" });
    expect(
      classifyTikTokInitError(rejection(429, "rate_limit_exceeded"))
    ).toMatchObject({ code: "RATE_LIMITED", retryable: true });
    // A lost or 5xx response may have created the publish.
    expect(classifyTikTokInitError(new Error("socket hang up"))).toMatchObject({
      code: "AMBIGUOUS_PUBLISH",
    });
    expect(
      classifyTikTokInitError(rejection(500, "internal_error"))
    ).toMatchObject({ code: "AMBIGUOUS_PUBLISH" });
  });

  it("maps FAILED reasons to definite or temporary failures", () => {
    expect(classifyTikTokFailReason("internal")).toMatchObject({
      retryable: true,
    });
    expect(classifyTikTokFailReason("video_pull_failed")).toMatchObject({
      code: "INVALID_MEDIA",
    });
    expect(classifyTikTokFailReason("spam_risk_text")).toMatchObject({
      code: "PUBLISH_REJECTED",
    });
    expect(classifyTikTokFailReason("auth_removed")).toMatchObject({
      code: "TOKEN_EXPIRED",
    });
  });

  it.each([
    { tiktokStatus: "INITIATED", tiktokPublishId: "" },
    { tiktokStatus: "UNKNOWN", tiktokPublishId: "existing" },
    {
      tiktokStatus: "PUBLISH_COMPLETE",
      tiktokPublishId: "existing",
      tiktokFailReason: "internal",
    },
    {
      tiktokStatus: "INITIATED",
      tiktokPublishId: "existing",
      tiktokTarget: null,
    },
    {
      tiktokStatus: "FAILED",
      tiktokPublishId: "existing",
      tiktokPublicPostId: "123",
    },
    {
      tiktokStatus: "PUBLISH_COMPLETE",
      tiktokPublishId: "existing",
      tiktokPublicPostId: 42,
    },
  ])("never creates another post from malformed progress %j", async (providerState) => {
    const post = vi
      .spyOn(axios, "post")
      .mockRejectedValue(new Error("unexpected request"));
    await expect(publishVideo({ providerState })).rejects.toMatchObject({
      code: "AMBIGUOUS_PUBLISH",
    });
    expect(post).not.toHaveBeenCalled();
  });

  it.each([
    { postId: "other" },
    { connectionId: "other" },
    { profileId: "other" },
    { privacy: "PUBLIC_TO_EVERYONE" },
    { privacy: "" },
    { extra: true },
  ])("rejects a different TikTok target before polling, completing or restarting %j", async (patch) => {
    const post = vi
      .spyOn(axios, "post")
      .mockRejectedValue(new Error("Unexpected request"));
    for (const tiktokStatus of ["PUBLISH_COMPLETE", "INITIATED", "FAILED"]) {
      await expect(
        publishVideo({
          providerState: {
            tiktokStatus,
            tiktokPublishId: "existing",
            tiktokTarget: { ...videoTarget, ...patch },
          },
        })
      ).rejects.toMatchObject({ code: "AMBIGUOUS_PUBLISH" });
    }
    expect(post).not.toHaveBeenCalled();
  });
  it.each([
    "   ",
    "bad id",
    123,
  ])("does not poll or save an invalid operation ID %j", async (publish_id) => {
    const post = vi
      .spyOn(axios, "post")
      .mockResolvedValueOnce({ data: { data: { publish_id } } })
      .mockResolvedValueOnce({
        data: { data: { status: "PUBLISH_COMPLETE" } },
      });
    const persistProviderState = vi.fn().mockResolvedValue(undefined);
    await expect(publishVideo({ persistProviderState })).rejects.toMatchObject({
      code: "AMBIGUOUS_PUBLISH",
    });
    expect(post).toHaveBeenCalledTimes(1);
    expect(persistProviderState).not.toHaveBeenCalled();
  });
  it("recovers an acknowledged TikTok result without another request", async () => {
    const post = vi.spyOn(axios, "post");
    const result = await publishVideo({
      providerState: {
        tiktokStatus: "PUBLISH_COMPLETE",
        tiktokPublishId: "existing",
        tiktokPublicPostId: "123",
      },
    });
    expect(result.platformPostId).toBe("123");
    expect(post).not.toHaveBeenCalled();
  });

  it("checkpoints a FAILED publish so a retry starts a new one instead of re-polling", async () => {
    const persistProviderState = vi.fn().mockResolvedValue(undefined);
    vi.spyOn(axios, "post")
      .mockResolvedValueOnce({ data: { data: { publish_id: "publish_bad" } } })
      .mockResolvedValueOnce({
        data: {
          data: { status: "FAILED", fail_reason: "frame_rate_check_failed" },
        },
      });
    await expect(publishVideo({ persistProviderState })).rejects.toMatchObject({
      code: "INVALID_MEDIA",
    });
    expect(persistProviderState).toHaveBeenLastCalledWith({
      tiktokStatus: "FAILED",
      tiktokPublishId: "publish_bad",
      tiktokTarget: videoTarget,
      tiktokFailReason: "frame_rate_check_failed",
    });

    const retry = vi
      .spyOn(axios, "post")
      .mockResolvedValueOnce({ data: { data: { publish_id: "publish_new" } } })
      .mockResolvedValueOnce({
        data: { data: { status: "PUBLISH_COMPLETE" } },
      });
    const result = await publishVideo({
      providerState: persistProviderState.mock.lastCall?.[0],
    });
    expect(result.platformPostId).toBe("publish_new");
    expect(retry.mock.calls[0]?.[0]).toContain("/video/init/");
  });

  it("reports inbox delivery as a distinct non-published outcome and never resends", async () => {
    const persistProviderState = vi.fn().mockResolvedValue(undefined);
    vi.spyOn(axios, "post")
      .mockResolvedValueOnce({
        data: { data: { publish_id: "publish_inbox" } },
      })
      .mockResolvedValueOnce({
        data: { data: { status: "SEND_TO_USER_INBOX" } },
      });
    const inbox = await publishVideo({ persistProviderState }).catch(
      (error: unknown) => error
    );
    expect(inbox).toMatchObject({ code: "MEDIA_PROCESSING_FAILED" });
    expect(String((inbox as Error).message)).toContain("inbox");
    expect(persistProviderState).toHaveBeenLastCalledWith({
      tiktokStatus: "SEND_TO_USER_INBOX",
      tiktokPublishId: "publish_inbox",
      tiktokTarget: videoTarget,
    });

    const post = vi.spyOn(axios, "post");
    await expect(
      publishVideo({ providerState: persistProviderState.mock.lastCall?.[0] })
    ).rejects.toMatchObject({ code: "MEDIA_PROCESSING_FAILED" });
    expect(post).not.toHaveBeenCalled();
  });

  it("rejects an over-long photo title before contacting TikTok", async () => {
    const post = vi.spyOn(axios, "post");
    await expect(
      Effect.runPromise(
        tiktokPublisher
          .publish({
            socialProviderId: "connection_tiktok",
            persistProviderState: vi.fn().mockResolvedValue(undefined),
            content: {
              postId: "post_photo",
              socialProviderId: "connection_tiktok",
              content: [
                {
                  order: 0,
                  name: "Photo",
                  title: "t".repeat(91),
                  text: "Caption",
                  tags: [],
                  media: [media("IMAGE", "one.jpg")],
                },
              ],
              providerSettings: {
                socialProviderId: "connection_tiktok",
                type: "TIKTOK",
                settings: settings(),
              },
            },
          })
          .pipe(Effect.provide(creatorStore()))
      )
    ).rejects.toMatchObject({ code: "PUBLISH_REJECTED" });
    expect(post).not.toHaveBeenCalled();
  });
});

it("requires a creator-selected audience and keeps every interaction opt-in", () => {
  expect(tiktokSettings.requiresConfiguration).toBe(true);
  expect(tiktokSettings.defaults).toEqual({
    allowComments: false,
    allowDuet: false,
    allowStitch: false,
    promotionContent: "NONE",
  });
});

it("stops before creator lookup when a TikTok token refresh reads another profile", async () => {
  let reads = 0;
  const fetcher = vi
    .fn()
    .mockRejectedValue(new Error("unexpected creator lookup"));
  vi.stubGlobal("fetch", fetcher);
  const store = Layer.succeed(ConnectionStore, {
    getSocialProviderWithDecryptedTokens: () =>
      Effect.sync(() => {
        const first = ++reads === 1;
        return {
          _id: "connection_tiktok",
          socialType: "TIKTOK" as const,
          profileId: first ? "creator_1" : "creator_2",
          accessToken: first ? "expired" : "other",
          refreshToken: "refresh",
          expiresIn: Date.now() + (first ? 0 : 12 * 3_600_000),
        };
      }),
    updateSocialProvider: () => Effect.void,
    withTokenRefreshLock: (_id, refresh) => refresh,
  });
  await expect(publishVideo({ store })).rejects.toMatchObject({
    code: "PROFILE_NOT_FOUND",
  });
  expect(reads).toBe(2);
  expect(fetcher).not.toHaveBeenCalled();
});
