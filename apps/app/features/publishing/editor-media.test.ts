import { describe, expect, it } from "vitest";
import {
  type EditorMediaDetail,
  hydrateEditorMedia,
} from "@/features/publishing/editor-media";

describe("hydrateEditorMedia", () => {
  it("keeps the referenced video authoritative when a thumbnail also exists", () => {
    const video: EditorMediaDetail = {
      id: "media_video123456",
      url: "https://media.test/video.mp4",
      bucketKey: "workspace/video.mp4",
      mediaType: "video",
      thumbnails: ["https://media.test/generated.jpg"],
      altText: null,
    };
    const thumbnail: EditorMediaDetail = {
      id: "media_thumb123456",
      url: "https://media.test/thumbnail.jpg",
      bucketKey: "workspace/thumbnail.jpg",
      mediaType: "image",
      thumbnails: [],
      altText: null,
    };

    const details = new Map([[video.id, video]]);
    const [automatic, frame] = hydrateEditorMedia(
      [{ id: video.id }, { id: video.id, thumbnailTimestamp: 0 }],
      details
    );
    expect(automatic?.thumbnailBucketUrl).toBe(video.thumbnails[0]);
    expect(frame?.thumbnailBucketUrl).toBeUndefined();
    expect(frame?.thumbnailTimestamp).toBe(0);
    const result = hydrateEditorMedia(
      [
        {
          id: video.id,
          thumbnailMediaId: thumbnail.id,
          thumbnailTimestamp: 0.75,
        },
      ],
      new Map([
        [video.id, video],
        [thumbnail.id, thumbnail],
      ])
    );

    expect(result[0]).toMatchObject({
      id: video.id,
      mediaType: "VIDEO",
      url: video.url,
      thumbnailBucketUrl: thumbnail.url,
      thumbnailMediaId: thumbnail.id,
    });
  });
});
