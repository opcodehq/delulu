import { Schema } from "effect";
import { describe, expect, it } from "vitest";
import { PostSegment } from "./post-group";
import { canReplacePublicationTarget } from "./post-revision";

describe("social revision content", () => {
  it("preserves presentation fields and authored metadata through validation", () => {
    const segment = {
      text: "A caption",
      title: "Video title",
      tags: ["launch"],
      delayMinutes: 3,
      media: [
        {
          id: "media_123456789012",
          altText: "A scene",
          thumbnailMediaId: "media_abcdefghijkl",
          thumbnailTimestamp: 2,
        },
      ],
    };
    expect(Schema.decodeUnknownSync(PostSegment)(segment)).toEqual(segment);
  });
});

describe("unstarted publication replacement", () => {
  it("permits an untouched pending plan and a preflight failure", () => {
    expect(
      canReplacePublicationTarget({
        status: "pending",
        attempts: 0,
        providerState: {},
      })
    ).toBe(true);
    expect(
      canReplacePublicationTarget({
        status: "failed",
        attempts: 0,
        providerState: {},
      })
    ).toBe(true);
  });
  it("permits a started target whose attempts all failed definitely", () => {
    expect(
      canReplacePublicationTarget({
        status: "failed",
        attempts: 2,
        retrySafe: true,
        providerState: {},
      })
    ).toBe(true);
  });
  it("rejects partial effects, unknown attempts and remote receipts", () => {
    const untouched = { status: "pending", attempts: 0, providerState: {} };
    expect(canReplacePublicationTarget({ ...untouched, attempts: 1 })).toBe(
      false
    );
    expect(
      canReplacePublicationTarget({
        ...untouched,
        attempts: 1,
        retrySafe: true,
        providerState: { publishedSegmentIds: ["remote-1"] },
      })
    ).toBe(false);
    expect(
      canReplacePublicationTarget({
        ...untouched,
        providerState: { publishedSegmentIds: ["remote-1"] },
      })
    ).toBe(false);
    expect(
      canReplacePublicationTarget({ ...untouched, platformPostId: "remote-1" })
    ).toBe(false);
    expect(
      canReplacePublicationTarget({ ...untouched, status: "publishing" })
    ).toBe(false);
    expect(
      canReplacePublicationTarget({ ...untouched, status: "published" })
    ).toBe(false);
  });
});
