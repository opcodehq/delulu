import { expect, it } from "vitest";
import { withCliApi } from "./cli-fixture.js";

const threads = "connection_threads00001";
const x = "connection_twitter00001";
const link = "https://example.test/news";
const segments = [
  { text: "First", media: [] },
  {
    text: "Next",
    media: [
      { id: "media_aaaaaaaaaaaa", altText: "Oak" },
      { id: "media_bbbbbbbbbbbb", altText: "Ash" },
    ],
  },
];
const accounts = [
  { id: threads, platform: "THREADS" },
  { id: x, platform: "TWITTER" },
  { id: "connection_linkedin1", platform: "LINKEDIN" },
].map((a) => ({
  ...a,
  profileId: a.id,
  username: null,
  displayName: null,
  profileImage: null,
  expiresAt: null,
}));
const now = "2031-01-01T00:00:00Z";
const post = {
  id: "post_aaaaaaaaaaaa",
  workspaceId: "ws",
  status: "draft",
  createdAt: now,
  updatedAt: now,
  source: "api",
  externalSubmissionId: null,
  draftVersion: 3,
  groups: [{ id: "original", isDefault: true, segments }],
  targets: [],
  draftTargets: [
    {
      connectionId: threads,
      groupId: "original",
      scheduledAt: null,
      settings: {
        platform: "THREADS",
        values: {
          replyControl: "followers",
          previewLink: link,
          topicTag: "Trees",
        },
      },
    },
  ],
};

it("preserves thread order, media, per-platform options and retry identity through CLI create and edit", async () => {
  const writes: unknown[] = [];
  let doc = JSON.stringify({ segments });
  const root = "/v1/workspaces/ws/";
  await withCliApi(
    async (req, res) => {
      res.setHeader("content-type", "application/json");
      const path = new URL(req.url!, "http://localhost").pathname;
      if (req.method === "GET" && path === root + "connections") {
        res.end(
          JSON.stringify({
            data: accounts,
            total: accounts.length,
            limit: 100,
            offset: 0,
          })
        );
        return;
      }
      if (req.method === "GET" && path === root + "posts/" + post.id) {
        res.end(JSON.stringify(post));
        return;
      }
      if (
        (req.method === "POST" && path === root + "posts") ||
        (req.method === "PATCH" && path === root + "posts/" + post.id)
      ) {
        let body = "";
        for await (const chunk of req) {
          body += chunk;
        }
        writes.push(JSON.parse(body));
        res.end(JSON.stringify(post));
        return;
      }
      res.writeHead(404).end();
    },
    async (run) => {
      const args = [
        "post",
        "--thread-file",
        "-",
        "--to",
        threads,
        "--to",
        x,
        "--threads-replies",
        "followers",
        "--threads-topic",
        "Trees",
        "--threads-preview",
        link,
      ];
      await run(...args);
      await run(...args);
      expect(writes).toHaveLength(1);
      expect(writes[0]).toMatchObject({
        groups: [{ segments }],
        targets: [
          { connectionId: threads, settings: post.draftTargets[0].settings },
          {
            connectionId: x,
            settings: {
              platform: "TWITTER",
              values: { replyRestriction: "everyone" },
            },
          },
        ],
      });
      const updated = [{ text: "Revised", media: [] }, segments[1]];
      doc = JSON.stringify({ segments: updated });
      await run(...args);
      expect(writes).toHaveLength(2);
      doc = JSON.stringify({
        segments: [{ text: "Revised" }, { text: "Next" }],
      });
      await run(
        "edit",
        post.id,
        "--thread-file",
        "-",
        "--clear-threads-preview",
        "--clear-threads-topic"
      );
      expect(writes[2]).toMatchObject({
        expectedDraftVersion: 3,
        groups: [{ id: "original", segments: updated }],
      });
      expect(writes[2]).toHaveProperty("targets.0.settings.values", {
        replyControl: "followers",
      });
      await expect(
        run("post", "--thread-file", "-", "--to", "linkedin")
      ).rejects.toMatchObject({ code: 2 });
      doc = JSON.stringify({ segments: [segments[1], segments[0]] });
      await expect(run(...args)).rejects.toMatchObject({ code: 2 });
      doc = JSON.stringify({
        segments: [
          { text: "private", media: [{ id: "./secret" }] },
          segments[0],
        ],
      });
      await expect(run(...args)).rejects.toMatchObject({ code: 2 });
      expect(writes).toHaveLength(3);
      doc = JSON.stringify({ segments: updated });
      await run(...args, "--at", "2035-01-01T00:00:00Z");
      const pollArgs = [
        ...args,
        "--poll-option",
        "Trees, shrubs",
        "--poll-option",
        "Flowers",
        "--poll-minutes",
        "60",
        "--replies",
        "verified",
      ];
      await run(...pollArgs);
      await run(...pollArgs);
      expect(writes).toHaveLength(5);
      expect(writes[4]).toHaveProperty("targets.1.settings.values", {
        replyRestriction: "verified",
        poll: { options: ["Trees, shrubs", "Flowers"], durationMinutes: 60 },
      });
      await expect(run(...pollArgs.slice(0, -4))).rejects.toMatchObject({
        code: 2,
      });
      await expect(run(...pollArgs, "--quote", "123")).rejects.toMatchObject({
        code: 2,
      });
      expect(writes).toHaveLength(5);
      expect(writes[3]).toMatchObject({
        intent: "schedule",
        targets: [
          { scheduledAt: "2035-01-01T00:00:00.000Z" },
          { scheduledAt: "2035-01-01T00:00:00.000Z" },
        ],
      });
    },
    () => doc
  );
}, 15_000);
