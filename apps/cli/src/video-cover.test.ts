import { once } from "node:events";
import { writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { expect, it } from "vitest";
import { type CliRunner, withCliApi } from "./cli-fixture.js";

const coverKey = /:cover$/;

const video = "media_aaaaaaaaaaaa";
const image = "media_bbbbbbbbbbbb";
const pending = "media_cccccccccccc";
const instagram = "connection_aaaaaaaaaaaa";
const youtube = "connection_bbbbbbbbbbbb";
const tiktok = "connection_cccccccccccc";

const linkedin = "connection_dddddddddddd";
const facebook = "connection_eeeeeeeeeeee";
const accounts = [
  { id: facebook, platform: "FACEBOOK" },
  { id: linkedin, platform: "LINKEDIN" },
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
const mediaView = (id: string) => ({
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
});
const create = ["post", "--draft", "--to", instagram, "--media", video];
const edit = ["edit", post.id];
interface CoverWrite {
  groups: { segments: { media: unknown[] }[] }[];
  externalSubmissionId: string;
}
function withCoverApi(
  check: (fixture: {
    run: CliRunner;
    reads: string[];
    writes: CoverWrite[];
    imports: unknown[];
  }) => Promise<void>
) {
  const writes: CoverWrite[] = [];
  const imports: unknown[] = [];
  const reads: string[] = [];
  return withCliApi(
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
        response.end(JSON.stringify(mediaView(id)));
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
    (run) => check({ run, writes, reads, imports }),
    ([command]) => (command === "post" ? "Film" : "")
  );
}

it(
  "binds frame and image selections to replay",
  () =>
    withCoverApi(async ({ run, writes, reads }) => {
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
    }),
  20_000
);
it(
  "edits and clears a saved cover without losing other media fields",
  () =>
    withCoverApi(async ({ run, writes }) => {
      await run(...edit, "--cover-frame", "0");
      await run(...edit, "--cover-frame", "0");
      await run(...edit, "--clear-cover");
      expect(writes[0]).toMatchObject({
        expectedDraftVersion: 3,
        groups: [{ segments: [{ text: "Film", title: "My title" }] }],
      });
      expect(writes[0]?.groups[0]?.segments[0]?.media).toEqual([
        { id: video, altText: "Sun", thumbnailTimestamp: 0 },
      ]);
      expect(writes[1]?.groups[0]?.segments[0]?.media).toEqual([
        { id: video, altText: "Sun" },
      ]);
      expect(writes).toHaveLength(2);
    }),
  20_000
);
it(
  "imports one cover for a replayed mixed TikTok and YouTube post",
  () =>
    withCoverApi(async ({ run, writes, imports }) => {
      const url = "https://example.test/thumb.jpg";
      const mixed = [
        "post",
        "--draft",
        "--to",
        tiktok,
        "--tiktok-privacy",
        "SELF_ONLY",
        "--tiktok-comments",
        "true",
        "--tiktok-promotion",
        "SELF",
        "--tiktok-aigc",
        "true",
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
      expect(writes[0]).toMatchObject({
        targets: [
          {
            settings: {
              platform: "TIKTOK",
              values: {
                privacy: "SELF_ONLY",
                allowComments: true,
                allowDuet: false,
                allowStitch: false,
                promotionContent: "SELF",
                isAigc: true,
              },
            },
          },
          { settings: { platform: "YOUTUBE" } },
        ],
      });
      expect(writes[0]?.groups[0]?.segments[0]?.media).toEqual([
        { id: video, thumbnailMediaId: image, thumbnailTimestamp: 0 },
      ]);
      expect(imports).toEqual([
        { url, idempotencyKey: expect.stringMatching(coverKey) },
      ]);
      expect(writes).toHaveLength(1);
    }),
  20_000
);
it.each([
  [...create, "--story", "--cover-frame", "0"],
  [...create, "--cover-frame=-1"],
  [...create, "--media", image, "--cover-frame", "1"],
  ["post", "--to", instagram, "--cover-frame", "1"],
  [...create, "--cover-frame", "3"],
  [...create, "--cover-image", pending],
  [...create, "--cover-image", video],
  [...edit, "--clear-cover", "--cover-frame", "0"],
  ["post", "--to", youtube, "--media", video, "--cover-frame", "1"],
])(
  "rejects invalid cover arguments without a post write %#",
  (...args) =>
    withCoverApi(async ({ run, writes }) => {
      await expect(run(...args)).rejects.toMatchObject({ code: 2 });
      expect(writes).toEqual([]);
    }),
  20_000
);

it("retries a lost post acknowledgment without reuploading the video or its cover", async () => {
  const received: string[] = [];
  const storage = createServer(async (req, res) => {
    if (
      req.method !== "PUT" ||
      req.url !== "/put" ||
      req.headers.authorization
    ) {
      res.writeHead(403).end();
      return;
    }
    let bytes = "";
    for await (const chunk of req) {
      bytes += chunk;
    }
    received.push(bytes);
    res.end();
  });
  storage.listen(0, "127.0.0.1");
  await once(storage, "listening");
  try {
    const address = storage.address();
    if (!address || typeof address === "string") {
      throw new Error("Missing upload listener");
    }
    const uploads: {
      filename: string;
      contentType: string;
      sizeBytes: number;
    }[] = [];
    const completions: string[] = [];
    const writes: unknown[] = [];
    await withCliApi(
      async (request, response) => {
        response.setHeader("content-type", "application/json");
        const path = request.url!.split("?")[0];
        let body = "";
        for await (const chunk of request) {
          body += chunk;
        }
        if (path === root + "connections") {
          response.end(
            JSON.stringify({
              data: accounts,
              total: accounts.length,
              limit: 100,
              offset: 0,
            })
          );
        } else if (path === root + "media/uploads") {
          const [{ filename, contentType, sizeBytes }] = JSON.parse(body);
          if (typeof sizeBytes !== "number" || sizeBytes < 0) {
            response
              .writeHead(400)
              .end(JSON.stringify({ error: "sizeBytes is required" }));
            return;
          }
          uploads.push({ filename, contentType, sizeBytes });
          const mediaId = filename === "film.mp4" ? video : image;
          response.end(
            JSON.stringify([
              {
                mediaId,
                bucketKey: mediaId,
                uploadUrl: `http://127.0.0.1:${address.port}/put`,
              },
            ])
          );
        } else if (path === root + "media/complete") {
          const id = JSON.parse(body)[0].mediaId;
          completions.push(id);
          response.end(
            completions.length === 1 ? "[" : JSON.stringify([mediaView(id)])
          );
        } else if (
          path === root + "media/" + video ||
          path === root + "media/" + image
        ) {
          response.end(JSON.stringify(mediaView(path.split("/").at(-1)!)));
        } else if (path === root + "posts" && request.method === "POST") {
          writes.push(JSON.parse(body));
          response.end(writes.length === 1 ? "{" : JSON.stringify(post));
        } else if (path === root + "posts/" + post.id) {
          response.end(JSON.stringify(post));
        } else {
          response.writeHead(404).end();
        }
      },
      async (run, home) => {
        const file = join(home, "film.mp4");
        const cover = join(home, "cover.jpg");
        await writeFile(file, "video");
        await writeFile(cover, "cover");
        const args = [
          "post",
          "--draft",
          "--to",
          instagram,
          "--media",
          file,
          "--cover-image",
          cover,
        ];
        await expect(run(...args)).rejects.toThrow();
        expect(writes).toHaveLength(0);
        expect(completions).toEqual([video]);
        await expect(run(...args)).rejects.toThrow();
        expect(completions).toEqual([video, video, image]);
        const filmUpload = {
          filename: "film.mp4",
          contentType: "video/mp4",
          sizeBytes: 5,
        };
        const coverUpload = {
          filename: "cover.jpg",
          contentType: "image/jpeg",
          sizeBytes: 5,
        };
        expect(uploads).toEqual([filmUpload, coverUpload]);
        expect(writes).toHaveLength(1);
        await run(...args);
        expect(writes).toEqual([writes[0], writes[0]]);
        expect(uploads).toEqual([filmUpload, coverUpload]);
        expect(received).toEqual(["video", "cover"]);
        await run(...args, "--new");
        expect(uploads).toEqual([
          filmUpload,
          coverUpload,
          filmUpload,
          coverUpload,
        ]);
      },
      () => "Film"
    );
    expect(received).toEqual(["video", "cover", "video", "cover"]);
  } finally {
    storage.close();
  }
}, 20_000);

it("does not mark pending media ready on first upload or replay", () =>
  withCoverApi(async ({ run, reads }) => {
    for (let i = 0; i < 2; i++) {
      await expect(run("upload", pending)).rejects.toMatchObject({ code: 5 });
    }
    expect(reads).toEqual([pending, pending]);
  }));

it("prepares an explicit LinkedIn image cover and rejects frame-only input", () =>
  withCoverApi(async ({ run, writes }) => {
    const args = ["post", "--to", linkedin, "--draft", "--media", video];
    await expect(run(...args, "--cover-frame", "1")).rejects.toMatchObject({
      code: 2,
    });
    await run(...args, "--cover-image", image);
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatchObject({
      groups: [
        { segments: [{ media: [{ id: video, thumbnailMediaId: image }] }] },
      ],
    });
  }));

it.each(["post", "edit"])(
  "binds LinkedIn resharing to the %s retry journal",
  (action) =>
    withCoverApi(async ({ run, writes }) => {
      const args = [
        ...(action === "edit" ? edit : ["post", "--draft"]),
        "--to",
        linkedin,
        "--privacy",
        "CONNECTIONS",
        "--linkedin-card",
        "https://example.test/news",
        "--linkedin-card-title",
        "News",
        "--linkedin-card-description",
        "New issue",
        "--linkedin-resharing",
      ];
      await run(...args, "disable");
      await run(...args, "disable");
      await run(...args, "allow");
      expect(writes).toHaveLength(2);
      for (const [index, disableResharing] of [true, false].entries()) {
        expect(writes[index]).toMatchObject({
          targets: [
            {
              connectionId: linkedin,
              settings: {
                platform: "LINKEDIN",
                values: {
                  visibility: "CONNECTIONS",
                  disableResharing,
                  card: {
                    uri: "https://example.test/news",
                    title: "News",
                    description: "New issue",
                  },
                },
              },
            },
          ],
        });
      }
    }),
  20_000
);

it.each(["post", "edit"])(
  "preserves LinkedIn poll choice order in %s retry identity",
  (action) =>
    withCoverApi(async ({ run, writes }) => {
      const args = [
        ...(action === "edit" ? edit : ["post", "--draft"]),
        "--to",
        linkedin,
        "--linkedin-poll-question",
        "When?",
        "--linkedin-poll-duration",
        "ONE_DAY",
        "--linkedin-poll-option",
        "Mon",
        "--linkedin-poll-option",
      ];
      await run(...args, "Tue");
      await run(...args, "Tue");
      await run(...args, "Wed");
      expect(writes).toHaveLength(2);
      for (const [index, day] of ["Tue", "Wed"].entries()) {
        expect(writes[index]).toMatchObject({
          targets: [
            {
              settings: {
                platform: "LINKEDIN",
                values: {
                  poll: {
                    question: "When?",
                    options: ["Mon", day],
                    duration: "ONE_DAY",
                  },
                },
              },
            },
          ],
        });
      }
    }),
  20_000
);

it.each(["post", "edit"])(
  "binds %s retry identity to the LinkedIn reshare source",
  (action) =>
    withCoverApi(async ({ run, writes }) => {
      const args = [
        ...(action === "edit" ? edit : ["post", "--draft"]),
        "--to",
        linkedin,
        "--linkedin-resharing",
        "disable",
        "--linkedin-reshare",
      ];
      await expect(run(...args, "urn:li:activity:42")).rejects.toMatchObject({
        code: 2,
      });
      for (const id of ["42", "42", "43"]) {
        await run(...args, "urn:li:share:" + id);
      }
      expect(writes).toHaveLength(2);
      for (const [index, id] of ["42", "43"].entries()) {
        expect(writes[index]).toMatchObject({
          targets: [
            {
              settings: {
                platform: "LINKEDIN",
                values: {
                  disableResharing: true,
                  reshareOf: "urn:li:share:" + id,
                },
              },
            },
          ],
        });
      }
    }),
  20_000
);

it.each(["post", "edit"])(
  "binds the %s retry identity to the LinkedIn mention recipient",
  (action) =>
    withCoverApi(async ({ run, writes }) => {
      const args = [
        ...(action === "edit" ? edit : ["post", "--draft"]),
        "--to",
        linkedin,
        "--linkedin-mention",
      ];
      await expect(
        run(...args, "0:urn:li:share:42=Film")
      ).rejects.toMatchObject({ code: 2 });
      for (const id of ["42", "42", "43"]) {
        await run(...args, "0:urn:li:organization:" + id + "=Film");
      }
      expect(writes).toHaveLength(2);
      for (const [index, id] of ["42", "43"].entries()) {
        expect(writes[index]).toMatchObject({
          targets: [
            {
              settings: {
                platform: "LINKEDIN",
                values: {
                  mentions: [
                    {
                      start: 0,
                      urn: "urn:li:organization:" + id,
                      name: "Film",
                    },
                  ],
                },
              },
            },
          ],
        });
      }
    }),
  20_000
);

it("reads TikTok creator restrictions for the selected workspace", async () => {
  const info = {
    creator_username: "film",
    privacy_level_options: ["SELF_ONLY"],
    comment_disabled: true,
    max_video_post_duration_sec: 60,
  };
  await withCliApi(
    async (request, response) => {
      if (
        request.method === "GET" &&
        request.url === root + "connections/" + tiktok + "/tiktok-creator-info"
      ) {
        response.setHeader("content-type", "application/json");
        response.end(JSON.stringify(info));
      } else {
        response.writeHead(404).end();
      }
    },
    async (run) => {
      expect(
        JSON.parse((await run("tiktok-creator", tiktok)).stdout).data
      ).toEqual(info);
    }
  );
});

it(
  "rejects missing consent and binds changed interactions to a new submission",
  () =>
    withCoverApi(async ({ run, writes }) => {
      const args = ["post", "--draft", "--to", tiktok, "--media", video];
      await expect(run(...args)).rejects.toMatchObject({ code: 2 });
      await expect(
        run(
          ...args,
          "--tiktok-privacy",
          "SELF_ONLY",
          "--tiktok-promotion",
          "PAID"
        )
      ).rejects.toMatchObject({ code: 2 });
      expect(writes).toHaveLength(0);
      for (const value of ["true", "true", "false"]) {
        await run(
          ...args,
          "--tiktok-privacy",
          "SELF_ONLY",
          "--tiktok-stitch",
          value
        );
      }
      expect(writes).toHaveLength(2);
      expect(writes[0]).toMatchObject({
        targets: [{ settings: { values: { allowStitch: true } } }],
      });
      expect(writes[1]).toMatchObject({
        targets: [{ settings: { values: { allowStitch: false } } }],
      });
    }),
  20_000
);

it(
  "keeps per-image alt text on workspace media and checks descriptions before replay",
  () =>
    withCoverApi(async ({ run, writes, imports }) => {
      const args = [
        "post",
        "--draft",
        "--to",
        facebook,
        "--media",
        image,
        "--media",
        "media_dddddddddddd",
        "--alt",
        "Blue, green",
        "--alt",
        "Sunset",
      ];
      await run(...args);
      expect(writes[0]).toMatchObject({
        targets: [
          {
            connectionId: facebook,
            settings: { platform: "FACEBOOK", values: { privacy: "PUBLIC" } },
          },
        ],
      });
      expect(writes[0]?.groups[0]?.segments[0]?.media).toEqual([
        { id: image, altText: "Blue, green" },
        { id: "media_dddddddddddd", altText: "Sunset" },
      ]);
      await run(...args);
      await expect(run(...args.slice(0, -1), "Sunrise")).rejects.toMatchObject({
        code: 2,
      });
      await expect(run(...args, "--alt", "Extra")).rejects.toMatchObject({
        code: 2,
      });
      await expect(run(...edit, "--alt", "No media")).rejects.toMatchObject({
        code: 2,
      });
      expect(writes).toHaveLength(1);
      await run(
        ...edit,
        "--media",
        image,
        "--media",
        "media_dddddddddddd",
        "--alt",
        "Blue",
        "--alt",
        "Sunrise"
      );
      expect(writes[1]?.groups[0]?.segments[0]?.media).toEqual([
        { id: image, altText: "Blue" },
        { id: "media_dddddddddddd", altText: "Sunrise" },
      ]);
      expect(imports).toHaveLength(0);
    }),
  20_000
);

it(
  "keeps the selected description when setting a cover and guards earlier operations",
  () =>
    withCoverApi(async ({ run, writes }) => {
      const args = [...create, "--cover-image", image];
      await run(...args);
      await expect(run(...args, "--alt", "Moon")).rejects.toMatchObject({
        code: 2,
      });
      await run(...args, "--alt", "Moon", "--new");
      await run(
        ...edit,
        "--media",
        video,
        "--cover-frame",
        "0",
        "--alt",
        "Dawn"
      );
      expect(writes.map((w) => w.groups[0]?.segments[0]?.media)).toEqual([
        [{ id: video, thumbnailMediaId: image }],
        [{ id: video, thumbnailMediaId: image, altText: "Moon" }],
        [{ id: video, thumbnailTimestamp: 0, altText: "Dawn" }],
      ]);
    }),
  20_000
);

it(
  "sends shared alt text on import and the ordered references",
  () =>
    withCoverApi(async ({ run, writes, imports }) => {
      const args = [
        "post",
        "--to",
        facebook,
        "--media",
        "https://example.test/blue.jpg",
        "--media",
        "media_dddddddddddd",
        "--alt",
        "Blue vase",
      ];
      await run(...args);
      await run(...args, "--alt", "Blue vase");
      expect(imports).toEqual([
        expect.objectContaining({
          url: "https://example.test/blue.jpg",
          altText: "Blue vase",
        }),
      ]);
      expect(writes).toHaveLength(1);
      expect(writes[0]?.groups[0]?.segments[0]?.media).toEqual([
        { id: image, altText: "Blue vase" },
        { id: "media_dddddddddddd", altText: "Blue vase" },
      ]);
    }),
  20_000
);
