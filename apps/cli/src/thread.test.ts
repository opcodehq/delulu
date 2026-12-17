import { expect, it } from "vitest";
import { type CliRunner, withCliApi } from "./cli-fixture.js";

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
const revised = [{ text: "Revised", media: [] }, segments[1]];

function withThreadApi(
  check: (fixture: {
    run: CliRunner;
    writes: unknown[];
    setSegments: (items: unknown[]) => void;
  }) => Promise<void>
) {
  const writes: unknown[] = [];
  let doc = JSON.stringify({ segments });
  const root = "/v1/workspaces/ws/";
  return withCliApi(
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

    (run) =>
      check({
        run,
        writes,
        setSegments: (items) => {
          doc = JSON.stringify({ segments: items });
        },
      }),
    () => doc
  );
}

it(
  "preserves thread order, media and per-platform options and keys retries by file contents and schedule",
  () =>
    withThreadApi(async ({ run, writes, setSegments }) => {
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

      setSegments(revised);
      await run(...args);
      expect(writes).toHaveLength(2);
      expect(writes[1]).toMatchObject({ groups: [{ segments: revised }] });
      await run(...args, "--at", "2035-01-01T00:00:00Z");
      expect(writes).toHaveLength(3);
      expect(writes[2]).toMatchObject({
        intent: "schedule",
        targets: [
          { scheduledAt: "2035-01-01T00:00:00.000Z" },
          { scheduledAt: "2035-01-01T00:00:00.000Z" },
        ],
      });
    }),
  15_000
);

it(
  "keeps attachments when editing a thread and clears the preview and topic",
  () =>
    withThreadApi(async ({ run, writes, setSegments }) => {
      setSegments([{ text: "Revised" }, { text: "Next" }]);
      await run(
        "edit",
        post.id,
        "--thread-file",
        "-",
        "--clear-threads-preview",
        "--clear-threads-topic"
      );
      expect(writes[0]).toMatchObject({
        expectedDraftVersion: 3,
        groups: [{ id: "original", segments: revised }],
      });
      expect(writes[0]).toHaveProperty("targets.0.settings.values", {
        replyControl: "followers",
      });

      expect(writes).toHaveLength(1);
    }),
  15_000
);

it(
  "rejects incompatible destinations, preview media and local file references before writing",
  () =>
    withThreadApi(async ({ run, writes, setSegments }) => {
      await expect(
        run("post", "--thread-file", "-", "--to", "linkedin")
      ).rejects.toMatchObject({ code: 2 });
      setSegments([segments[1], segments[0]]);
      await expect(run(...args)).rejects.toMatchObject({ code: 2 });
      setSegments([
        { text: "private", media: [{ id: "./secret" }] },
        segments[0],
      ]);
      await expect(run(...args)).rejects.toMatchObject({ code: 2 });

      expect(writes).toHaveLength(0);
    }),
  15_000
);

it(
  "replays an identical X poll and rejects incomplete and quoted polls",
  () =>
    withThreadApi(async ({ run, writes, setSegments }) => {
      setSegments(revised);
      await run(...args);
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
      expect(writes).toHaveLength(2);
      expect(writes[1]).toHaveProperty("targets.1.settings.values", {
        replyRestriction: "verified",
        poll: { options: ["Trees, shrubs", "Flowers"], durationMinutes: 60 },
      });
      await expect(run(...pollArgs.slice(0, -4))).rejects.toMatchObject({
        code: 2,
      });
      await expect(run(...pollArgs, "--quote", "123")).rejects.toMatchObject({
        code: 2,
      });
      expect(writes).toHaveLength(2);
    }),
  15_000
);

it(
  "keys X reply retries by parent without turning other targets into replies",
  () =>
    withThreadApi(async ({ run, writes }) => {
      const parent = "1987654321098765432";
      const reply = [...args, "--reply-to", parent];
      await run(...reply);
      await run(...reply);
      expect(writes).toHaveLength(1);
      expect(writes[0]).toHaveProperty(
        "targets.1.settings.values.replyToTweetId",
        parent
      );
      expect(writes[0]).not.toHaveProperty(
        "targets.0.settings.values.replyToTweetId"
      );
      await run(...args, "--reply-to", "456");
      expect(writes[1]).toHaveProperty(
        "targets.1.settings.values.replyToTweetId",
        "456"
      );
      await expect(run(...reply, "--quote", "789")).rejects.toMatchObject({
        code: 2,
      });
      await expect(
        run(...args, "--reply-to", "https://elsewhere.test/wiz/status/1")
      ).rejects.toMatchObject({ code: 2 });
      expect(writes).toHaveLength(2);
    }),
  15_000
);
