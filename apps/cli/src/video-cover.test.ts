import { expect, it } from "vitest";
import { withCliApi } from "./cli-fixture.js";

const coverKey = /:cover$/;

it("binds frame and image selections to replay and edits the draft without changing its other media fields", async () => {
  const video = "media_aaaaaaaaaaaa";
  const image = "media_bbbbbbbbbbbb";
  const pending = "media_cccccccccccc";
  const instagram = "connection_aaaaaaaaaaaa";
  const youtube = "connection_bbbbbbbbbbbb";
  const tiktok = "connection_cccccccccccc";
  const imports: unknown[] = [];
  const accounts = [
    { id: tiktok, platform: "TIKTOK" },
    { id: instagram, platform: "INSTAGRAM" },
    { id: youtube, platform: "YOUTUBE" },
  ].map((row) => ({
    ...row,
    profileId: row.id,
    username: null,
    displayName: null,
    profileImage: null,
    expiresAt: null,
  }));
  const root = "/v1/workspaces/ws/";
  const createdAt = "2031-01-01T00:00:00Z";
  const post = {
    id: "post_aaaaaaaaaaaa",
    workspaceId: "ws",
    status: "draft",
    createdAt,
    updatedAt: createdAt,
    source: "api",
    externalSubmissionId: null,
    draftVersion: 3,
    groups: [
      {
        id: "video",
        isDefault: true,
        segments: [
          {
            text: "Film",
            title: "My title",
            media: [{ id: video, thumbnailMediaId: image, altText: "Sun" }],
          },
        ],
      },
    ],
    targets: [],
    draftTargets: [
      {
        connectionId: instagram,
        groupId: "video",
        scheduledAt: null,
        settings: {
          platform: "INSTAGRAM",
          values: {
            shareToFeed: true,
            shareToStory: false,
            trialReels: false,
            graduationStrategy: "MANUAL",
          },
        },
      },
    ],
  };
  const writes: {
    groups: { segments: { media: unknown[] }[] }[];
    externalSubmissionId: string;
  }[] = [];
  const reads: string[] = [];
  await withCliApi(
    async (request, response) => {
      response.setHeader("content-type", "application/json");
      const path = new URL(request.url!, "http://localhost").pathname;
      if (request.method === "GET" && path === root + "connections") {
        response.end(
          JSON.stringify({
            data: accounts,
            total: accounts.length,
            limit: 100,
            offset: 0,
          })
        );
      } else if (
        (request.method === "POST" && path === root + "media/imports") ||
        (request.method === "GET" &&
          [video, image, pending].some((id) => path === root + "media/" + id))
      ) {
        if (request.method === "POST") {
          let body = "";
          for await (const chunk of request) {
            body += chunk;
          }
          imports.push(JSON.parse(body));
        }
        const id = request.method === "POST" ? image : path.split("/").at(-1)!;
        reads.push(id);
        response.end(
          JSON.stringify({
            id,
            mediaType: id === video ? "video" : "image",
            url: "https://example.test/" + id,
            bucketKey: id,
            mimeType: null,
            sizeBytes: "200",
            width: null,
            height: null,
            durationSeconds: id === video ? 3 : null,
            thumbnails: [],
            altText: null,
            status: id === pending ? "pending" : "ready",
            createdAt,
          })
        );
      } else if (
        request.method === "GET" &&
        path === root + "posts/" + post.id
      ) {
        response.end(JSON.stringify(post));
      } else if (
        (request.method === "POST" && path === root + "posts") ||
        (request.method === "PATCH" && path === root + "posts/" + post.id)
      ) {
        let body = "";
        for await (const chunk of request) {
          body += chunk;
        }
        writes.push(JSON.parse(body));
        response.end(JSON.stringify(post));
      } else {
        response.writeHead(404).end();
      }
    },
    async (run) => {
      const create = ["post", "--draft", "--to", instagram, "--media", video];
      await run(...create, "--cover-frame", "0");
      await run(...create, "--cover-frame", "0.0");
      expect(reads).toEqual([video]);
      await run(...create, "--cover-frame", "1.25");
      await run(...create, "--cover-image", image);
      expect(writes.map((w) => w.groups[0]?.segments[0]?.media)).toEqual([
        [{ id: video, thumbnailTimestamp: 0 }],
        [{ id: video, thumbnailTimestamp: 1.25 }],
        [{ id: video, thumbnailMediaId: image }],
      ]);
      expect(new Set(writes.map((w) => w.externalSubmissionId)).size).toBe(3);
      const edit = ["edit", post.id];
      await run(...edit, "--cover-frame", "0");
      await run(...edit, "--cover-frame", "0");
      await run(...edit, "--clear-cover");
      expect(writes[3]).toMatchObject({
        expectedDraftVersion: 3,
        groups: [{ segments: [{ text: "Film", title: "My title" }] }],
      });
      expect(writes[3]?.groups[0]?.segments[0]?.media).toEqual([
        { id: video, altText: "Sun", thumbnailTimestamp: 0 },
      ]);
      expect(writes[4]?.groups[0]?.segments[0]?.media).toEqual([
        { id: video, altText: "Sun" },
      ]);
      const url = "https://example.test/thumb.jpg";
      const mixed = [
        "post",
        "--draft",
        "--to",
        tiktok,
        "--to",
        youtube,
        "--media",
        video,
        "--cover-frame",
        "0",
        "--cover-image",
        url,
      ];
      await run(...mixed);
      await run(...mixed);
      expect(writes[5]?.groups[0]?.segments[0]?.media).toEqual([
        { id: video, thumbnailMediaId: image, thumbnailTimestamp: 0 },
      ]);
      expect(imports).toEqual([
        { url, idempotencyKey: expect.stringMatching(coverKey) },
      ]);
      for (const args of [
        [...create, "--story", "--cover-frame", "0"],
        [...create, "--cover-frame=-1"],
        [...create, "--media", image, "--cover-frame", "1"],
        ["post", "--to", instagram, "--cover-frame", "1"],
        [...create, "--cover-frame", "3"],
        [...create, "--cover-image", pending],
        [...create, "--cover-image", video],
        [...edit, "--clear-cover", "--cover-frame", "0"],
        ["post", "--to", youtube, "--media", video, "--cover-frame", "1"],
      ]) {
        await expect(run(...args)).rejects.toMatchObject({ code: 2 });
      }
      expect(writes).toHaveLength(6);
    },
    ([command]) => (command === "post" ? "Film" : "")
  );
}, 20_000);
