import { FIXTURE_NOW } from "./fixture-time";

export interface MediaUploadFixtureConfig {
  mediaUploadWrites?: {
    stage: "prepare" | "put" | "complete";
    payload?: unknown;
    headers?: Record<string, string>;
    size?: number;
  }[];
}
const uploadPath = /^\/v1\/workspaces\/workspace_[ab]\/media\/uploads$/;
const completePath = /^\/v1\/workspaces\/workspace_[ab]\/media\/complete$/;
const png =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jp1sAAAAASUVORK5CYII=";
export const createMediaUploadFixtures = (config: MediaUploadFixtureConfig) => {
  let declaredSize = 0;
  return (
    pathname: string,
    method: string,
    init?: RequestInit,
    requestPayload?: unknown
  ) => {
    const record = (
      value: NonNullable<MediaUploadFixtureConfig["mediaUploadWrites"]>[number]
    ) => {
      config.mediaUploadWrites ??= [];
      config.mediaUploadWrites.push(value);
    };
    if (method === "POST" && uploadPath.test(pathname)) {
      const payload = requestPayload as { sizeBytes: number }[];
      declaredSize = payload[0]!.sizeBytes;
      record({ stage: "prepare", payload });
      return {
        status: 200,
        body: [
          {
            mediaId: "media_123456789012",
            bucketKey: "sealed/media_123456789012.png",
            uploadUrl: "https://fixture.local/objects/opaque-upload",
            uploadHeaders: {
              "content-type": "image/png",
              "content-length": String(declaredSize),
              "if-none-match": "*",
            },
            expiresAt: "2026-10-09T13:00:00.000Z",
          },
        ],
      };
    }
    if (method === "PUT" && pathname === "/objects/opaque-upload") {
      record({
        stage: "put",
        headers: Object.fromEntries(new Headers(init?.headers).entries()),
        size: init?.body instanceof Blob ? init.body.size : -1,
      });
      return { status: 200, body: {} };
    }
    if (method === "POST" && completePath.test(pathname)) {
      record({ stage: "complete", payload: requestPayload });
      return {
        status: 200,
        body: [
          {
            id: "media_123456789012",
            bucketKey: "sealed/media_123456789012.png",
            url: png,
            mediaType: "image",
            mimeType: "image/png",
            sizeBytes: String(declaredSize),
            width: 1,
            height: 1,
            durationSeconds: null,
            thumbnails: [],
            altText: null,
            status: "ready",
            createdAt: FIXTURE_NOW,
          },
        ],
      };
    }
    return null;
  };
};
