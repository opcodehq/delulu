import { BLUESKY_MAX_IMAGES } from "@delulu/core/publishing/bluesky";
import { SocialTypes } from "@delulu/core/publishing/post";
import { describe, expect, it } from "vitest";
import {
  canAddMediaType,
  getDynamicMediaLimits,
  PLATFORM_CHARACTER_LIMITS,
  shouldDefaultUseVideoLayout,
  shouldUseMultiPostLayout,
} from "@/features/publishing/platform-rules";

it("caps Bluesky image selection at the same limit as the publisher", () => {
  const images = Array.from({ length: BLUESKY_MAX_IMAGES }, () => ({
    mediaType: "IMAGE" as const,
  }));
  expect(getDynamicMediaLimits(SocialTypes.BLUESKY, images)).toMatchObject({
    maxImages: BLUESKY_MAX_IMAGES,
    remainingImages: 0,
    canAddImages: false,
    canAddVideos: false,
  });
});

it("keeps the YouTube thumbnail separate from its one video attachment", () => {
  const limits = getDynamicMediaLimits(SocialTypes.YOUTUBE, []);
  expect(limits).toMatchObject({
    maxImages: 0,
    canAddImages: false,
    canAddVideos: true,
    canMixTypes: false,
    acceptedMimeTypes: ["video/mp4", "video/quicktime", "video/webm"],
  });
  expect(canAddMediaType(SocialTypes.YOUTUBE, "IMAGE", [])).toMatchObject({
    canAdd: false,
    reason: expect.stringContaining("thumbnail"),
  });
  for (const mediaType of ["VIDEO", "IMAGE", "DOCUMENT"] as const) {
    expect(
      getDynamicMediaLimits(SocialTypes.YOUTUBE, [{ mediaType }])
    ).toMatchObject({
      canAddImages: false,
      canAddVideos: false,
      remainingImages: 0,
      remainingVideos: 0,
    });
  }
});

describe("TikTok composer media modes", () => {
  it("allows a photo carousel without requiring a video", () => {
    const empty = getDynamicMediaLimits(SocialTypes.TIKTOK, []);
    expect(empty).toMatchObject({
      maxImages: 35,
      maxVideos: 1,
      canAddImages: true,
      canAddVideos: true,
      canMixTypes: false,
    });
    expect(
      getDynamicMediaLimits(SocialTypes.TIKTOK, [{ mediaType: "IMAGE" }])
    ).toMatchObject({
      remainingImages: 34,
      canAddImages: true,
      canAddVideos: false,
    });
  });

  it("keeps video and photo-carousel modes mutually exclusive", () => {
    expect(
      getDynamicMediaLimits(SocialTypes.TIKTOK, [{ mediaType: "VIDEO" }])
    ).toMatchObject({
      canAddImages: false,
      canAddVideos: false,
      canMixTypes: false,
    });
  });

  it("does not force the video-only layout for TikTok", () => {
    expect(shouldDefaultUseVideoLayout([SocialTypes.TIKTOK])).toBe(false);
    expect(shouldDefaultUseVideoLayout([SocialTypes.YOUTUBE])).toBe(true);
  });
});

describe("Pinterest Pin media", () => {
  it("offers one image or video and prevents adding a second attachment", () => {
    expect(getDynamicMediaLimits(SocialTypes.PINTEREST, [])).toMatchObject({
      maxImages: 1,
      maxVideos: 1,
      canAddImages: true,
      canAddVideos: true,
      acceptedMimeTypes: ["image/*", "video/*"],
    });
    expect(
      getDynamicMediaLimits(SocialTypes.PINTEREST, [{ mediaType: "IMAGE" }])
    ).toMatchObject({
      canAddImages: false,
      canAddVideos: false,
      remainingImages: 0,
    });
  });
});

describe("Google Business Profile photo media", () => {
  it("offers one JPG or PNG photo and no video", () => {
    expect(
      getDynamicMediaLimits(SocialTypes.GOOGLE_BUSINESS, [])
    ).toMatchObject({
      maxImages: 1,
      maxVideos: 0,
      canAddImages: true,
      canAddVideos: false,
      acceptedMimeTypes: ["image/jpeg", "image/png"],
    });
    expect(
      getDynamicMediaLimits(SocialTypes.GOOGLE_BUSINESS, [
        { mediaType: "IMAGE" },
      ])
    ).toMatchObject({ canAddImages: false, remainingImages: 0 });
    expect(PLATFORM_CHARACTER_LIMITS[SocialTypes.GOOGLE_BUSINESS]).toBe(1500);
    expect(shouldUseMultiPostLayout(SocialTypes.GOOGLE_BUSINESS, [])).toBe(
      false
    );
  });
});

describe("threaded composer layout", () => {
  it("supports multiple ordered posts for X, Threads and Bluesky", () => {
    expect(shouldUseMultiPostLayout(SocialTypes.TWITTER, [])).toBe(true);
    expect(shouldUseMultiPostLayout(SocialTypes.THREADS, [])).toBe(true);
    expect(shouldUseMultiPostLayout(SocialTypes.BLUESKY, [])).toBe(true);
  });

  it("supports shared threaded content when every default target supports it", () => {
    expect(
      shouldUseMultiPostLayout(SocialTypes.DEFAULT, [
        SocialTypes.TWITTER,
        SocialTypes.THREADS,
        SocialTypes.BLUESKY,
      ])
    ).toBe(true);
  });

  it("keeps shared content single-post for empty or mixed targets", () => {
    expect(shouldUseMultiPostLayout(SocialTypes.DEFAULT, [])).toBe(false);
    expect(
      shouldUseMultiPostLayout(SocialTypes.DEFAULT, [
        SocialTypes.TWITTER,
        SocialTypes.LINKEDIN,
      ])
    ).toBe(false);
  });
});

describe.each([
  SocialTypes.THREADS,
  SocialTypes.INSTAGRAM,
])("%s carousel media", (platform) => {
  it("allows mixed media until the shared twenty-item cap", () => {
    expect(
      getDynamicMediaLimits(platform, [
        { mediaType: "IMAGE" },
        { mediaType: "VIDEO" },
      ])
    ).toMatchObject({
      canMixTypes: true,
      canAddImages: true,
      canAddVideos: true,
      remainingImages: 18,
      remainingVideos: 18,
    });
    expect(
      getDynamicMediaLimits(
        platform,
        Array.from({ length: 20 }, () => ({ mediaType: "VIDEO" as const }))
      )
    ).toMatchObject({
      canAddImages: false,
      canAddVideos: false,
      remainingImages: 0,
    });
  });
});

it("allows twenty LinkedIn images without mixing in a video or document", () => {
  const images = Array.from({ length: 20 }, () => ({
    mediaType: "IMAGE" as const,
  }));
  expect(
    getDynamicMediaLimits(SocialTypes.LINKEDIN, images.slice(1))
  ).toMatchObject({
    canAddImages: true,
    remainingImages: 1,
    canAddVideos: false,
    canAddDocuments: false,
  });
  expect(getDynamicMediaLimits(SocialTypes.LINKEDIN, images)).toMatchObject({
    canAddImages: false,
    remainingImages: 0,
  });
});

it("limits Snapchat Spotlight to one video", () => {
  expect(shouldDefaultUseVideoLayout([SocialTypes.SNAPCHAT])).toBe(true);
  expect(getDynamicMediaLimits(SocialTypes.SNAPCHAT, [])).toMatchObject({
    acceptedMimeTypes: ["video/mp4"],
    canAddImages: false,
    canAddVideos: true,
  });
  expect(
    getDynamicMediaLimits(SocialTypes.SNAPCHAT, [{ mediaType: "VIDEO" }])
  ).toMatchObject({ canAddVideos: false, remainingVideos: 0 });
});
