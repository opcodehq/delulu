import { describe, expect, it } from "vitest";
import { parseTranscriptionRequest } from "./transcription-request";

describe("Instagram transcription requests", () => {
  it("normalizes a pasted Reel link and removes tracking", () => {
    expect(
      parseTranscriptionRequest({
        url: "https://instagram.com/reels/abc_123/?igsh=tracking",
      })
    ).toEqual({
      reelId: "abc_123",
      reelUrl: "https://www.instagram.com/reel/abc_123/",
      videoUrl: undefined,
    });
  });

  it("accepts a single-video post and the extension's existing request format", () => {
    expect(
      parseTranscriptionRequest({ url: "https://www.instagram.com/p/post123/" })
        .reelId
    ).toBe("post123");
    const legacy = {
      reelId: "abc",
      reelUrl: "https://www.instagram.com/reel/abc/",
      videoUrl: "https://video.cdninstagram.com/clip.mp4",
    };
    expect(parseTranscriptionRequest(legacy)).toEqual(legacy);
  });

  it.each([
    null,
    [],
    {},
    { url: "http://instagram.com/reel/abc/" },
    { url: "https://instagram.com.attacker.test/reel/abc/" },
    { url: "https://instagram.com@attacker.test/reel/abc/" },
    { url: "https://instagram.com/stories/user/123/" },
    { reelUrl: "https://instagram.com/reel/abc/", reelId: "other" },
    { url: "https://instagram.com/reel/abc/", videoUrl: {} },
  ])("rejects invalid or mismatched input: %j", (input) => {
    expect(() => parseTranscriptionRequest(input)).toThrow();
  });
});
