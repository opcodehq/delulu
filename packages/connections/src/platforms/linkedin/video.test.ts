import axios from "axios";
import { Effect, Layer } from "effect";
import { afterEach, expect, it, vi } from "vitest";
import { canResumePublish } from "../../publish-recovery";
import { ConnectionStore } from "../../services/connection-store";
import type { PublishContext } from "../../types";
import { linkedinPublisher } from "./publish";
import { uploadVideoParts } from "./video";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
const source = "https://media.example.test/video.mp4";
const cover = "https://media.example.test/cover.jpg";
const upload = "https://www.linkedin.com/dms-uploads/asset/";
const video = "urn:li:video:asset";
const size = 80 * 1024;
const thumbnailUploadUrl = upload + "thumbnail?signature=private";

function setup({
  custom = true,
  coverSize = 3,
  ticket = thumbnailUploadUrl,
  thumbnailStatus = 201,
  organization = false,
  wrongOwner = false,
} = {}) {
  const profileId = organization ? "urn:li:organization:123" : "person123";
  const owner = organization ? profileId : "urn:li:person:person123";
  const store = Layer.succeed(ConnectionStore, {
    getSocialProviderWithDecryptedTokens: () =>
      Effect.succeed({
        _id: "conn",
        profileId,
        username: "test",
        socialType: "LINKEDIN" as const,
        accessToken: "token",
        linkedinTargetType: organization
          ? ("organization" as const)
          : ("member" as const),
      }),
    updateSocialProvider: () => Effect.void,
  });
  const calls: string[] = [];
  const put = vi.fn(async (url: string, init: RequestInit) => {
    calls.push(url);
    if (url === ticket) {
      return new Response(null, { status: thumbnailStatus });
    }
    return new Response(null, { status: 200, headers: { etag: "part-id" } });
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      if (init.method === "PUT") {
        return put(url, init);
      }
      if (url === cover) {
        return new Response("jpg", {
          headers: {
            "content-type": "image/jpeg",
            "content-length": String(coverSize),
          },
        });
      }
      if (url !== source) {
        throw new Error("Unexpected source");
      }
      return new Response(new Uint8Array(size), {
        headers: {
          "content-length": String(size),
          "content-type": "video/mp4",
        },
      });
    })
  );

  const post = vi.spyOn(axios, "post").mockImplementation(async (url) => {
    calls.push(url);
    if (url.endsWith("initializeUpload")) {
      return {
        data: {
          value: {
            video,
            uploadToken: "",
            thumbnailUploadUrl: ticket,
            uploadInstructions: [
              { uploadUrl: upload + "video", firstByte: 0, lastByte: size - 1 },
            ],
          },
        },
      };
    }
    if (url.endsWith("finalizeUpload")) {
      return { data: {} };
    }
    return {
      status: 201,
      headers: { "x-restli-id": "urn:li:share:1234" },
      data: {},
    };
  });
  vi.spyOn(axios, "get").mockResolvedValue({
    data: {
      id: video,
      owner: wrongOwner ? "urn:li:person:other" : owner,
      status: "AVAILABLE",
    },
  });
  const run = (
    progress: Pick<
      PublishContext,
      "providerState" | "persistProviderState" | "isPublishActive"
    > = {}
  ) =>
    Effect.runPromise(
      linkedinPublisher
        .publish({
          ...progress,
          socialProviderId: "conn",
          content: {
            postId: "post",
            socialProviderId: "conn",
            content: [
              {
                order: 0,
                name: "Video",
                text: "Demo",
                tags: [],
                media: [
                  {
                    mediaType: "VIDEO",
                    bucketKey: "clip.mp4",
                    url: source,
                    thumbnailBucketUrl: cover,
                    thumbnailBucketKey: custom ? "key.jpg" : undefined,
                  },
                ],
              },
            ],
          },
        })
        .pipe(Effect.provide(store))
    );
  return { post, put, run, calls, owner };
}

it.each([
  0, 1, 2, 3,
])("stops LinkedIn video delivery after %i authorized writes", async (limit) => {
  const { run, calls } = setup({ organization: true });
  await expect(
    run({
      isPublishActive: async (id) =>
        id === "urn:li:organization:123" && calls.length < limit,
    })
  ).rejects.toMatchObject({ code: "PROFILE_NOT_FOUND" });
  expect(calls).toHaveLength(limit);
});

it.each([
  false,
  true,
])("uploads the selected still without credentials before finalizing, organization=%s", async (organization) => {
  const { post, run, calls, put, owner } = setup({ organization });
  await run();
  expect(post.mock.calls[0]?.[1]).toMatchObject({
    initializeUploadRequest: { owner, uploadThumbnail: true },
  });
  expect(calls).toEqual([
    "https://api.linkedin.com/rest/videos?action=initializeUpload",
    upload + "video",
    thumbnailUploadUrl,
    "https://api.linkedin.com/rest/videos?action=finalizeUpload",
    "https://api.linkedin.com/rest/posts",
  ]);
  const init = put.mock.calls[1]![1];
  expect(init.redirect).toBe("manual");
  const headers = new Headers(init.headers);
  expect(headers.get("media-type-family")).toBe("STILLIMAGE");
  expect(headers.get("content-type")).toBe("application/octet-stream");
  for (const [, options] of put.mock.calls) {
    expect(new Headers(options.headers).has("authorization")).toBe(false);
  }
  expect(await new Response(init.body).text()).toBe("jpg");
  expect(post.mock.calls[1]?.[1]).toMatchObject({
    finalizeUploadRequest: { video, uploadedPartIds: ["part-id"] },
  });
  expect(post.mock.calls[2]?.[1]).toMatchObject({
    author: owner,
    isReshareDisabledByAuthor: false,
    content: { media: { id: video } },
  });
});
it("leaves auto-generated previews out of LinkedIn", async () => {
  const { post, run, put } = setup({ custom: false });
  await run();
  expect(post.mock.calls[0]?.[1]).toMatchObject({
    initializeUploadRequest: { uploadThumbnail: false },
  });
  expect(put).toHaveBeenCalledTimes(1);
});
it.each([
  "",
  "https://other.test/upload",
  "http://www.linkedin.com/dms-uploads/1",
])("stops before transferring bytes for invalid cover URL %s", async (ticket) => {
  const { post, run, put } = setup({ ticket });
  await expect(run()).rejects.toThrow();
  expect(post).toHaveBeenCalledTimes(1);
  expect(put).not.toHaveBeenCalled();
});
it("rejects oversized covers before sending video parts", async () => {
  const { run, put } = setup({ coverSize: 8 * 1024 * 1024 + 1 });
  await expect(run()).rejects.toThrow("8 MiB");
  expect(put).not.toHaveBeenCalled();
});
it("stops before finalization when the thumbnail is rejected", async () => {
  const { post, run } = setup({ thumbnailStatus: 403 });
  await expect(run()).rejects.toThrow("thumbnail");
  expect(post).toHaveBeenCalledTimes(1);
});
it("does not publish a video returned for another owner", async () => {
  const { post, run } = setup({ wrongOwner: true });
  await expect(run()).rejects.toThrow();
  expect(post).toHaveBeenCalledTimes(2);
});

const first = { uploadUrl: upload + "first", firstByte: 0, lastByte: 2 };
const second = { uploadUrl: upload + "second", firstByte: 3, lastByte: 5 };
it("stops when the source changes between LinkedIn parts", async () => {
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(
      new Response("abc", {
        status: 206,
        headers: { "content-range": "bytes 0-2/5", etag: '"first"' },
      })
    )
    .mockResolvedValueOnce(new Response(null, { headers: { etag: "part-id" } }))
    .mockResolvedValueOnce(new Response(null, { status: 412 }));
  vi.stubGlobal("fetch", fetcher);
  await expect(
    uploadVideoParts(
      { video, uploadToken: "token", uploadInstructions: [first, second] },
      { url: source, size: 5, etag: '"first"' },
      vi.fn()
    )
  ).rejects.toThrow("Media changed");
  expect(fetcher).toHaveBeenCalledTimes(3);
  for (const index of [0, 2]) {
    expect(
      new Headers(fetcher.mock.calls[index][1].headers).get("if-match")
    ).toBe('"first"');
  }
});
it("keeps the provider part IDs in order and clips the last range to the actual file", async () => {
  const calls: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      if (init.method === "PUT") {
        calls.push(url + " " + (await new Response(init.body).text()));
        return new Response(null, {
          headers: { etag: url === first.uploadUrl ? "etag-a" : "etag-b" },
        });
      }
      const range = new Headers(init.headers).get("range");
      calls.push(String(range));
      const initial = range === "bytes=0-2";
      return new Response(initial ? "abc" : "de", {
        status: 206,
        headers: { "content-range": initial ? "bytes 0-2/5" : "bytes 3-4/5" },
      });
    })
  );
  const result = await uploadVideoParts(
    { video, uploadToken: "token", uploadInstructions: [first, second] },
    { url: source, size: 5 },
    vi.fn()
  );
  expect(result).toEqual({
    video,
    uploadToken: "token",
    uploadedPartIds: ["etag-a", "etag-b"],
  });
  expect(calls).toEqual([
    "bytes=0-2",
    first.uploadUrl + " abc",
    "bytes=3-4",
    second.uploadUrl + " de",
  ]);
});
it.each([
  { instructions: [first] },
  { instructions: [second, first] },
  { instructions: [first, { ...second, firstByte: 4 }] },
  { instructions: [first, { ...second, firstByte: 2 }] },
  { instructions: [first, { ...second, uploadUrl: first.uploadUrl }] },
  {
    instructions: [
      first,
      { ...second, uploadUrl: "https://untrusted.test/upload" },
    ],
  },
])("rejects invalid video part instructions before reading bytes %#", async ({
  instructions,
}) => {
  const read = vi.fn();
  vi.stubGlobal("fetch", read);
  await expect(
    uploadVideoParts(
      { video, uploadToken: "", uploadInstructions: instructions },
      { url: source, size: 5 },
      vi.fn()
    )
  ).rejects.toThrow();
  expect(read).not.toHaveBeenCalled();
});

const target = {
  postId: "post",
  connectionId: "conn",
  profileId: "person123",
  segmentCount: 1,
};
it("reuses only the finalized upload and fences post creation before sending it", async () => {
  const { run, post, put } = setup();
  const states: Record<string, unknown>[] = [];
  const persistProviderState = async (value: Record<string, unknown>) => {
    states.push(value);
    if (value.stage === "linkedin_creating") {
      throw new Error("lease lost");
    }
  };
  await expect(run({ persistProviderState })).rejects.toThrow();
  expect(post).toHaveBeenCalledTimes(2);
  expect(states.map((s) => s.stage)).toEqual([
    "linkedin_processing",
    "linkedin_creating",
  ]);
  const [processing, creating] = states;
  expect(JSON.stringify(states)).not.toContain("https:");
  for (const reason of ["expired-lease", "retryable-error"] as const) {
    expect(canResumePublish("LINKEDIN", processing, reason, target)).toBe(true);
    expect(canResumePublish("LINKEDIN", creating, reason, target)).toBe(false);
    expect(
      canResumePublish("LINKEDIN", processing, reason, {
        ...target,
        profileId: "other",
      })
    ).toBe(false);
  }
  for (const state of [
    creating,
    { ...processing, coverKey: "changed" },
    { ...processing, videoKey: "another" },
    { ...processing, visibility: "CONNECTIONS" },
    { ...processing, disableResharing: true },
    { ...processing, remoteId: "ambiguous" },
  ]) {
    await expect(
      run({ providerState: state, persistProviderState })
    ).rejects.toThrow();
  }
  expect(post).toHaveBeenCalledTimes(2);
  const persist = vi.fn(async (_state: Record<string, unknown>) => undefined);
  await run({ providerState: processing, persistProviderState: persist });
  expect(persist.mock.calls[0]?.[0]).toEqual(creating);
  expect(post).toHaveBeenCalledTimes(3);
  expect(put).toHaveBeenCalledTimes(2);
});
