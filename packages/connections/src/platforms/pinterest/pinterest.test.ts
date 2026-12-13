import type { SocialPublishInputType } from "@delulu/core/publishing/post";
import axios from "axios";
import { Effect, Layer } from "effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConnectionStore } from "../../services/connection-store";
import { pinterestPublisher } from "./publish";

const Store = Layer.succeed(ConnectionStore, {
  getSocialProviderWithDecryptedTokens: () =>
    Effect.succeed({
      _id: "connection_pinterest",
      socialType: "PINTEREST" as const,
      accessToken: "private-access",
      profileId: "profile-pinterest",
    }),
  updateSocialProvider: () => Effect.void,
});
const content = (): SocialPublishInputType => ({
  postId: "post-pin",
  socialProviderId: "connection_pinterest",
  content: [
    {
      order: 0,
      name: "Pin",
      title: "An authored title",
      text: "An authored description",
      tags: [],
      media: [
        {
          mediaType: "IMAGE",
          url: "https://media.example.test/pin.jpg",
          altText: "A green vase",
        },
      ],
    },
  ],
  providerSettings: {
    socialProviderId: "connection_pinterest",
    type: "PINTEREST",
    settings: {
      boardId: "222",
      boardSectionId: "333",
      destinationLink: "https://shop.example.test/vase",
    },
  },
});
const publish = (value = content()) =>
  Effect.runPromise(
    pinterestPublisher
      .publish({
        socialProviderId: "connection_pinterest",
        content: value,
      })
      .pipe(Effect.provide(Store))
  );

const sectionResponse = () =>
  Response.json({ items: [{ id: "333", name: "Home" }], bookmark: null });
function stubPinFetch(
  other?: (url: string, init: RequestInit) => Promise<Response>
) {
  const lookup = vi.fn(async (url: string, init: RequestInit) => {
    if (new URL(url).pathname === "/v5/boards/222/sections") {
      return sectionResponse();
    }
    if (other) {
      return other(url, init);
    }
    throw new Error("Unexpected request");
  });
  vi.stubGlobal("fetch", lookup);
  return lookup;
}
beforeEach(() => {
  stubPinFetch();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("Pinterest selected destination", () => {
  it("uses the selected board and authored link and returns the Pin permalink", async () => {
    const get = vi
      .spyOn(axios, "get")
      .mockResolvedValue({ data: { id: "222" } });
    const post = vi.spyOn(axios, "post").mockResolvedValue({
      data: { id: "444", link: "https://shop.example.test/vase" },
    });
    const result = await publish();
    expect(get).toHaveBeenCalledWith(
      "https://api.pinterest.com/v5/boards/222",
      expect.anything()
    );
    expect(post.mock.calls[0]?.[1]).toEqual({
      board_id: "222",
      board_section_id: "333",
      title: "An authored title",
      description: "An authored description",
      link: "https://shop.example.test/vase",
      alt_text: "A green vase",
      media_source: {
        source_type: "image_url",
        url: "https://media.example.test/pin.jpg",
      },
    });
    expect(result.platformPostUrl).toBe("https://www.pinterest.com/pin/444/");
  });

  it("does not substitute the image URL when no click-through link was authored", async () => {
    vi.spyOn(axios, "get").mockResolvedValue({ data: { id: "222" } });
    const post = vi
      .spyOn(axios, "post")
      .mockResolvedValue({ data: { id: "444" } });
    const value = content();
    value.providerSettings = {
      socialProviderId: "connection_pinterest",
      type: "PINTEREST",
      settings: { boardId: "222" },
    };
    await publish(value);
    expect(fetch).not.toHaveBeenCalled();
    expect(post.mock.calls[0]?.[1]).not.toHaveProperty("link");
  });

  it("rejects an absent board before any network call", async () => {
    const get = vi
      .spyOn(axios, "get")
      .mockResolvedValue({ data: { items: [] } });
    const post = vi
      .spyOn(axios, "post")
      .mockResolvedValue({ data: { id: "444" } });
    const value = content();
    value.providerSettings = undefined;
    await expect(publish(value)).rejects.toMatchObject({
      code: "PUBLISH_REJECTED",
    });
    expect(get).not.toHaveBeenCalled();
    expect(post).not.toHaveBeenCalled();
  });

  it("never falls back to a different board when the selected destination is inaccessible", async () => {
    vi.spyOn(axios, "get").mockRejectedValue({ response: { status: 404 } });
    const post = vi
      .spyOn(axios, "post")
      .mockResolvedValue({ data: { id: "444" } });
    await expect(publish()).rejects.toMatchObject({
      code: "API_ERROR",
      retryable: false,
    });
    expect(post).not.toHaveBeenCalled();
  });

  it("keeps a lost create response ambiguous rather than retrying the external mutation", async () => {
    vi.spyOn(axios, "get").mockResolvedValue({ data: { id: "222" } });
    const post = vi
      .spyOn(axios, "post")
      .mockRejectedValue(new Error("connection closed"));
    await expect(publish()).rejects.toMatchObject({
      code: "AMBIGUOUS_PUBLISH",
      retryable: false,
    });
    expect(post).toHaveBeenCalledOnce();
  });

  it("requires a durable provider ID after create", async () => {
    vi.spyOn(axios, "get").mockResolvedValue({ data: { id: "222" } });
    vi.spyOn(axios, "post").mockResolvedValue({ data: {} });
    await expect(publish()).rejects.toMatchObject({
      code: "AMBIGUOUS_PUBLISH",
      retryable: false,
    });
  });

  it("does not silently discard additional images", async () => {
    const get = vi
      .spyOn(axios, "get")
      .mockResolvedValue({ data: { items: [] } });
    const value = content();
    value.content[0]!.media.push({
      mediaType: "IMAGE",
      url: "https://media.example.test/another.jpg",
    });
    await expect(publish(value)).rejects.toMatchObject({
      code: "INVALID_MEDIA",
    });
    expect(get).not.toHaveBeenCalled();
  });
});

const pinVideo = () => {
  const value = content();
  value.content[0].media = [
    {
      mediaType: "VIDEO",
      url: "https://media.example.test/video.mp4",
      bucketKey: "video.mp4",
      thumbnailTimestamp: 2.7,
      altText: "Spinning vase",
    },
  ];
  return value;
};
const progress = {
  pinterestMediaId: "123",
  pinterestTarget: {
    postId: "post-pin",
    connectionId: "connection_pinterest",
    profileId: "profile-pinterest",
    boardId: "222",
    boardSectionId: "333",
    videoKey: "video.mp4",
  },
  pinterestPolls: 1,
};
const videoRun = (
  state: Record<string, unknown>,
  persist: (s: Record<string, unknown>) => Promise<void>,
  value = pinVideo()
) =>
  Effect.runPromise(
    pinterestPublisher
      .publish({
        socialProviderId: "connection_pinterest",
        content: value,
        providerState: state,
        persistProviderState: persist,
      })
      .pipe(Effect.provide(Store))
  );

it("streams a signed upload once, resumes processing and closes recovery before creating one Pin", async () => {
  let saved: Record<string, unknown> = {};
  const persist = async (s: Record<string, unknown>) => {
    saved = s;
  };
  const uploadUrl =
    "https://pinterest-media-upload.s3-accelerate.amazonaws.com/";
  const post = vi
    .spyOn(axios, "post")
    .mockResolvedValueOnce({
      data: {
        media_type: "video",
        media_id: "123",
        upload_url: uploadUrl,
        upload_parameters: {
          key: "file-key",
          policy: "signed",
          "Content-Type": "multipart/form-data",
        },
      },
    })
    .mockRejectedValueOnce(new Error("lost response"));
  vi.spyOn(axios, "get").mockImplementation(async (url) => ({
    data: url.includes("/boards/")
      ? { id: "222" }
      : {
          media_id: "123",
          media_type: "video",
          status: saved.pinterestPolls === 0 ? "processing" : "succeeded",
        },
  }));
  let uploaded: Request | undefined;
  let form: FormData | undefined;
  const fetcher = vi.fn(async (url: string, init: RequestInit) => {
    if (url === uploadUrl) {
      uploaded = new Request(url, init);
      form = await uploaded.formData();
      return new Response(null, { status: 204 });
    }
    return new Response("video", {
      headers: { "content-length": "5", "content-type": "video/mp4" },
    });
  });
  stubPinFetch(fetcher);
  await expect(videoRun(saved, persist)).rejects.toMatchObject({
    code: "PUBLISH_CONTINUATION",
  });
  expect(saved).toEqual(progress);
  expect(uploaded?.headers.has("authorization")).toBe(false);

  expect(form?.get("policy")).toBe("signed");
  expect(await (form?.get("file") as File).text()).toBe("video");
  await expect(videoRun(saved, persist)).rejects.toMatchObject({
    code: "AMBIGUOUS_PUBLISH",
  });
  expect(post.mock.calls[1]?.[1]).toMatchObject({
    board_id: "222",
    board_section_id: "333",
    alt_text: "Spinning vase",
    media_source: {
      source_type: "video_id",
      media_id: "123",
      cover_image_key_frame_time: 2,
    },
  });
  await expect(videoRun(saved, persist)).rejects.toMatchObject({
    code: "AMBIGUOUS_PUBLISH",
  });
  expect(post).toHaveBeenCalledTimes(2);
  expect(fetcher).toHaveBeenCalledTimes(2);
});

it("prefers an authored cover and records a confirmed video Pin", async () => {
  const value = pinVideo();
  value.content[0].media[0].thumbnailBucketUrl =
    "https://media.example.test/cover.jpg";
  vi.spyOn(axios, "get")
    .mockResolvedValueOnce({ data: { id: "222" } })
    .mockResolvedValueOnce({
      data: { media_id: "123", media_type: "video", status: "succeeded" },
    });
  const post = vi
    .spyOn(axios, "post")
    .mockResolvedValue({ data: { id: "555" } });
  const persist = vi.fn().mockResolvedValue(undefined);
  const result = await videoRun(progress, persist, value);
  expect(persist).toHaveBeenLastCalledWith({
    stage: "pinterest_published",
    profileId: "profile-pinterest",
    pinId: "555",
    postId: value.postId,
    connectionId: "connection_pinterest",
    boardId: "222",
    boardSectionId: "333",
  });
  expect(result.platformPostId).toBe("555");
  expect(post.mock.calls[0]?.[1]).toHaveProperty("media_source", {
    source_type: "video_id",
    media_id: "123",
    cover_image_url: "https://media.example.test/cover.jpg",
  });
});
it.each([
  "failed",
  "unknown",
  "wrong id",
  "expired",
  "lease lost",
])("never creates a video Pin after %s", async (reason) => {
  vi.spyOn(axios, "get")
    .mockResolvedValueOnce({ data: { id: "222" } })
    .mockResolvedValueOnce({
      data: {
        media_id: reason === "wrong id" ? "999" : "123",
        media_type: "video",
        status:
          reason === "expired"
            ? "processing"
            : reason === "lease lost"
              ? "succeeded"
              : reason,
      },
    });
  const post = vi
    .spyOn(axios, "post")
    .mockRejectedValue(new Error("unexpected"));
  await expect(
    videoRun(
      { ...progress, pinterestPolls: reason === "expired" ? 29 : 1 },
      async () => {
        if (reason === "lease lost") {
          throw new Error("lease lost");
        }
      }
    )
  ).rejects.toMatchObject({
    code:
      reason === "lease lost" ? "AMBIGUOUS_PUBLISH" : "MEDIA_PROCESSING_FAILED",
  });
  expect(post).not.toHaveBeenCalled();
});

it.each([
  "truncated",
  "oversized",
  "unknown length",
  "unsigned endpoint",
])("rejects a %s video transfer without sending a Pin", async (reason) => {
  vi.spyOn(axios, "get").mockResolvedValue({ data: { id: "222" } });
  const post = vi.spyOn(axios, "post").mockResolvedValueOnce({
    data: {
      media_type: "video",
      media_id: "123",
      upload_url:
        reason === "unsigned endpoint"
          ? "http://example.test/"
          : "https://pinterest-media-upload.s3-accelerate.amazonaws.com/",
      upload_parameters: { key: "key" },
    },
  });
  const fetcher = vi.fn(async (url: string, init: RequestInit) => {
    if (init.method === "POST") {
      await new Request(url, init).arrayBuffer();
      return new Response(null, { status: 204 });
    }
    return new Response("video", {
      headers:
        reason === "unknown length"
          ? {}
          : { "content-length": reason === "truncated" ? "6" : "4" },
    });
  });
  stubPinFetch(fetcher);
  const save = vi.fn();
  await expect(videoRun({}, save)).rejects.toBeDefined();
  expect(save).not.toHaveBeenCalled();
  expect(post).toHaveBeenCalledOnce();
  if (reason === "unsigned endpoint") {
    expect(fetcher).not.toHaveBeenCalled();
  }
});

it.each([
  { connectionId: "other" },
  { boardId: "999" },
  { boardSectionId: null },
  { profileId: "other" },
  { postId: "other" },
  { videoKey: "another.mp4" },
])("rejects video progress for a different destination %j", async (change) => {
  const get = vi.spyOn(axios, "get").mockResolvedValue({ data: { id: "222" } });
  const post = vi
    .spyOn(axios, "post")
    .mockRejectedValue(new Error("unexpected"));
  await expect(
    videoRun(
      {
        ...progress,
        pinterestTarget: { ...progress.pinterestTarget, ...change },
      },
      vi.fn()
    )
  ).rejects.toMatchObject({ code: "AMBIGUOUS_PUBLISH" });
  expect(get).not.toHaveBeenCalled();
  expect(post).not.toHaveBeenCalled();
});

it("matches upload ownership against the token reloaded inside the refresh lock", async () => {
  let locked = false;
  const store = Layer.succeed(
    ConnectionStore,
    ConnectionStore.of({
      getSocialProviderWithDecryptedTokens: () =>
        Effect.succeed({
          _id: "connection_pinterest",
          socialType: "PINTEREST",
          profileId: locked ? "new-profile" : "profile-pinterest",
          accessToken: locked ? "new-token" : "expired",
          refreshToken: "renew",
          expiresIn: locked ? Date.now() + 86_400_000 : 0,
        }),
      updateSocialProvider: () => Effect.void,
      withTokenRefreshLock: <A, E>(
        _id: string,
        refresh: Effect.Effect<A, E>
      ) => {
        locked = true;
        return refresh;
      },
    })
  );
  const get = vi
    .spyOn(axios, "get")
    .mockRejectedValue(new Error("Unexpected lookup"));
  const post = vi
    .spyOn(axios, "post")
    .mockRejectedValue(new Error("Unexpected create"));
  await expect(
    Effect.runPromise(
      pinterestPublisher
        .publish({
          socialProviderId: "connection_pinterest",
          content: pinVideo(),
          providerState: progress,
          persistProviderState: vi.fn(),
        })
        .pipe(Effect.provide(store))
    )
  ).rejects.toMatchObject({ code: "AMBIGUOUS_PUBLISH" });
  expect(locked).toBe(true);
  expect(get).not.toHaveBeenCalled();
  expect(post).not.toHaveBeenCalled();
});

it("refreshes under the connection lock before a scheduled Pin reads the board", async () => {
  const update = vi.fn(() => Effect.void);
  const lock = vi.fn();
  const store = Layer.succeed(
    ConnectionStore,
    ConnectionStore.of({
      getSocialProviderWithDecryptedTokens: () =>
        Effect.succeed({
          _id: "connection_pinterest",
          socialType: "PINTEREST",
          accessToken: "expired",
          profileId: "profile-pinterest",
          refreshToken: "renew",
          expiresIn: 0,
        }),
      updateSocialProvider: update,
      withTokenRefreshLock: <A, E>(
        id: string,
        refresh: Effect.Effect<A, E>
      ) => {
        lock(id);
        return refresh;
      },
    })
  );
  const requests = stubPinFetch(async () =>
    Response.json({
      access_token: "fresh",
      refresh_token: "rotated",
      expires_in: 86_400,
    })
  );
  const get = vi.spyOn(axios, "get").mockResolvedValue({ data: { id: "222" } });
  vi.spyOn(axios, "post").mockResolvedValue({ data: { id: "555" } });
  await Effect.runPromise(
    pinterestPublisher
      .publish({ socialProviderId: "connection_pinterest", content: content() })
      .pipe(Effect.provide(store))
  );
  expect(requests.mock.calls.at(-1)?.[1]).toMatchObject({
    headers: { authorization: "Bearer fresh" },
  });
  expect(lock).toHaveBeenCalledTimes(1);
  expect(update).toHaveBeenCalledWith(
    expect.objectContaining({ accessToken: "fresh", refreshToken: "rotated" })
  );
  expect(get).toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({ headers: { Authorization: "Bearer fresh" } })
  );
});

it.each([
  content,
  pinVideo,
])("rejects a different board before any upload or Pin creation", async (make) => {
  vi.spyOn(axios, "get").mockResolvedValue({ data: { id: "999" } });
  const post = vi
    .spyOn(axios, "post")
    .mockResolvedValue({ data: { id: "555" } });
  await expect(videoRun({}, vi.fn(), make())).rejects.toMatchObject({
    code: "PUBLISH_REJECTED",
  });
  expect(post).not.toHaveBeenCalled();
});

it.each([
  { board_id: "999" },
  { board_section_id: "999" },
])("requires reconciliation on a conflicting Pin receipt %j", async (change) => {
  vi.spyOn(axios, "get").mockResolvedValue({ data: { id: "222" } });
  const post = vi
    .spyOn(axios, "post")
    .mockResolvedValue({ data: { id: "555", ...change } });
  await expect(publish()).rejects.toMatchObject({
    code: "AMBIGUOUS_PUBLISH",
    retryable: false,
  });
  expect(post).toHaveBeenCalledOnce();
});

it("rejects an ad-only board even when its ID was entered manually", async () => {
  vi.spyOn(axios, "get").mockResolvedValue({
    data: { id: "222", is_ads_only: true },
  });
  const post = vi
    .spyOn(axios, "post")
    .mockResolvedValue({ data: { id: "555" } });
  await expect(publish()).rejects.toMatchObject({ code: "PUBLISH_REJECTED" });
  expect(post).not.toHaveBeenCalled();
});

it("keeps the confirmed Pin identity available for the worker when checkpoint storage fails", async () => {
  vi.spyOn(axios, "get").mockResolvedValue({ data: { id: "222" } });
  const post = vi
    .spyOn(axios, "post")
    .mockResolvedValue({ data: { id: "444" } });
  const save = vi
    .fn()
    .mockRejectedValue(new Error("Lost checkpoint acknowledgement"));
  const result = await videoRun({}, save, content());
  expect(result.platformPostId).toBe("444");
  expect(post).toHaveBeenCalledOnce();
  expect(save).toHaveBeenCalledOnce();
  expect(save).toHaveBeenCalledWith({
    stage: "pinterest_published",
    profileId: "profile-pinterest",
    pinId: "444",
    postId: "post-pin",
    connectionId: "connection_pinterest",
    boardId: "222",
    boardSectionId: "333",
  });
});

describe("Pinterest section membership", () => {
  it.each([
    "gone",
    "ad-only",
    "revoked",
    "limited",
    "cycle",
    "broken",
  ])("stops before video registration for a %s section lookup", async (scenario) => {
    vi.spyOn(axios, "get").mockResolvedValue({ data: { id: "222" } });
    const post = vi
      .spyOn(axios, "post")
      .mockRejectedValue(new Error("unexpected upload"));
    let pages = 0;
    const lookup = vi.fn(async () => {
      pages++;
      if (scenario === "revoked" || scenario === "limited") {
        return new Response(null, {
          status: scenario === "revoked" ? 403 : 429,
        });
      }
      if (scenario === "broken") {
        return Response.json({});
      }
      return Response.json({
        items:
          scenario === "ad-only"
            ? [{ id: "333", name: "Hidden", is_ads_only: true }]
            : [],
        bookmark: scenario === "cycle" ? (pages % 2 ? "next" : "first") : null,
      });
    });
    vi.stubGlobal("fetch", lookup);
    await expect(publish(pinVideo())).rejects.toMatchObject({
      code: (
        {
          gone: "PUBLISH_REJECTED",
          "ad-only": "PUBLISH_REJECTED",
          revoked: "API_ERROR",
          limited: "RATE_LIMITED",
          cycle: "NETWORK_ERROR",
          broken: "NETWORK_ERROR",
        } as Record<string, string>
      )[scenario],
      retryable: ["limited", "cycle", "broken"].includes(scenario),
    });
    expect(post).not.toHaveBeenCalled();
    expect(lookup).toHaveBeenCalledTimes(scenario === "cycle" ? 3 : 1);
  });
  it("finds the selected section past an empty page using the original opaque bookmark", async () => {
    vi.spyOn(axios, "get").mockResolvedValue({ data: { id: "222" } });
    const post = vi.spyOn(axios, "post").mockResolvedValue({
      data: { id: "444", board_id: "222", board_section_id: "333" },
    });
    const lookup = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ items: [], bookmark: "a+b/c=" }))
      .mockResolvedValueOnce(
        Response.json({ items: [{ id: "333", name: "Home" }], bookmark: null })
      );
    vi.stubGlobal("fetch", lookup);
    await publish();
    expect(lookup).toHaveBeenCalledTimes(2);
    const url = new URL(lookup.mock.calls[1]?.[0]);
    expect(url.pathname).toBe("/v5/boards/222/sections");
    expect(url.searchParams.get("bookmark")).toBe("a+b/c=");
    expect(lookup.mock.calls[1]?.[1]).toMatchObject({
      redirect: "error",
      headers: { authorization: "Bearer private-access" },
    });
    expect(post).toHaveBeenCalledOnce();
  });
  it("rejects a different content connection before making requests", async () => {
    const input = content();
    input.socialProviderId = "different";
    const get = vi
      .spyOn(axios, "get")
      .mockRejectedValue(new Error("unexpected lookup"));
    await expect(publish(input)).rejects.toMatchObject({
      code: "PUBLISH_REJECTED",
    });
    expect(get).not.toHaveBeenCalled();
  });
});
