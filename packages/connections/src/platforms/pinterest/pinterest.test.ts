import type { SocialPublishInputType } from "@delulu/core/publishing/post";
import axios from "axios";
import { Effect, Layer } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";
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

afterEach(() => vi.restoreAllMocks());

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
