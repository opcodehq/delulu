import { PostGroupId } from "@delulu/core";
import { Schema } from "effect";
import { describe, expect, it } from "vitest";
import {
  applyTwitterPostOptions,
  makeComposerPostWrite,
  makeSimplePostWrite,
  submissionGroupId,
} from "./post-write.js";

describe("makeSimplePostWrite", () => {
  it("generates group ids accepted by the backend domain schema", () => {
    const post = makeSimplePostWrite({
      caption: "Production post",
      connections: [{ id: "connection_aaaaaaaaaaaa", platform: "INSTAGRAM" }],
    });

    const groupId = post.groups[0]?.id;
    expect(groupId).toBeDefined();
    expect(() => Schema.decodeUnknownSync(PostGroupId)(groupId)).not.toThrow();
    expect(post.targets[0]?.groupId).toBe(groupId);
  });

  it("rejects temporary browser media ids before creating a poisoned post", () => {
    expect(() =>
      makeSimplePostWrite({
        caption: "Production post",
        connections: [{ id: "connection_aaaaaaaaaaaa", platform: "INSTAGRAM" }],
        mediaIds: ["063286ba-6a68-4656-88bc-97a8e9b2a55e"],
      })
    ).toThrow("Selected media is not ready");
  });

  it("preserves connection-specific Instagram trial reel settings", () => {
    const post = makeSimplePostWrite({
      caption: "Trial reel",
      connections: [
        {
          id: "connection_aaaaaaaaaaaa",
          platform: "INSTAGRAM",
          settings: {
            platform: "INSTAGRAM",
            values: {
              shareToFeed: true,
              shareToStory: false,
              trialReels: true,
              graduationStrategy: "SS_PERFORMANCE",
            },
          },
        },
      ],
    });

    expect(post.targets[0]?.settings).toEqual({
      platform: "INSTAGRAM",
      values: {
        shareToFeed: true,
        shareToStory: false,
        trialReels: true,
        graduationStrategy: "SS_PERFORMANCE",
      },
    });
  });

  it("preserves a post-specific video thumbnail reference", () => {
    const post = makeSimplePostWrite({
      caption: "Video with a custom cover",
      connections: [{ id: "connection_aaaaaaaaaaaa", platform: "INSTAGRAM" }],
      media: [
        {
          id: "media_video1234567",
          thumbnailMediaId: "media_thumb1234567",
        },
      ],
    } as Parameters<typeof makeSimplePostWrite>[0]);

    expect(post.groups[0]?.segments[0]?.media).toEqual([
      {
        id: "media_video1234567",
        thumbnailMediaId: "media_thumb1234567",
      },
    ]);
  });

  it("preserves publish-now intent in the atomic create payload", () => {
    const post = makeSimplePostWrite({
      caption: "Publish exactly once",
      connections: [{ id: "connection_aaaaaaaaaaaa", platform: "LINKEDIN" }],
      intent: "publish_now",
      idempotencyKey: "agent-run-123",
    });

    expect(post.intent).toBe("publish_now");
    expect(post.externalSubmissionId).toBe("agent-run-123");
  });
});

describe("makeComposerPostWrite", () => {
  it("preserves ordered default and connection-specific thread segments", () => {
    const post = makeComposerPostWrite({
      segments: [
        { text: "Default one", media: [] },
        { text: "Default two", media: [] },
      ],
      connections: [
        { id: "connection_aaaaaaaaaaaa", platform: "TWITTER" },
        {
          id: "connection_bbbbbbbbbbbb",
          platform: "THREADS",
          segments: [
            { text: "Threads one", media: [] },
            { text: "Threads two", media: [] },
          ],
        },
      ],
      intent: "draft",
      source: "app",
    });

    expect(post.groups).toHaveLength(2);
    expect(post.groups.find((group) => group.isDefault)?.segments).toEqual([
      { text: "Default one", media: [] },
      { text: "Default two", media: [] },
    ]);

    const threadsTarget = post.targets.find(
      (target) => target.connectionId === "connection_bbbbbbbbbbbb"
    );
    const threadsGroup = post.groups.find(
      (group) => group.id === threadsTarget?.groupId
    );
    expect(threadsGroup?.isDefault).toBe(false);
    expect(threadsGroup?.segments).toEqual([
      { text: "Threads one", media: [] },
      { text: "Threads two", media: [] },
    ]);
    expect(post.source).toBe("app");
    expect(post.intent).toBe("draft");
  });
});

it.each([
  {
    replyRestriction: "following" as const,
    quoteTweetId: "https://x.com/wiz/status/1234567890123456789",
  },
  {
    replyRestriction: "everyone" as const,
    format: "article" as const,
    articleTitle: "Native Article",
  },
])("retains X publishing settings in composer payload: %j", (values) => {
  const settings = { platform: "TWITTER" as const, values };
  const post = makeComposerPostWrite({
    segments: [{ text: "Article body", media: [] }],
    connections: [
      { id: "connection_aaaaaaaaaaaa", platform: "TWITTER", settings },
    ],
    intent: "draft",
  });
  expect(post.targets[0]?.settings).toEqual(settings);
});

describe("applyTwitterPostOptions", () => {
  const x = { id: "connection_aaaaaaaaaaaa", platform: "TWITTER" };
  const threads = { id: "connection_bbbbbbbbbbbb", platform: "THREADS" };

  it("preserves a saved reply target on edits and clears it only when requested", () => {
    const saved = {
      ...x,
      settings: {
        platform: "TWITTER" as const,
        values: {
          replyRestriction: "everyone" as const,
          replyToTweetId: "123",
        },
      },
    };
    expect(
      applyTwitterPostOptions([saved], { replyRestriction: "following" })[0]
        ?.settings.values
    ).toEqual({ replyRestriction: "following", replyToTweetId: "123" });
    expect(
      applyTwitterPostOptions([saved], { replyToPost: null })[0]?.settings
        .values.replyToTweetId
    ).toBeUndefined();
    expect(() =>
      applyTwitterPostOptions([saved], { quotePost: "456" })
    ).toThrow("reply");
    expect(() => applyTwitterPostOptions([x], { replyToPost: " " })).toThrow(
      "reply"
    );
    expect(() =>
      applyTwitterPostOptions([x], {
        replyToPost: "123",
        articleTitle: "Article",
      })
    ).toThrow("reply");
  });

  it("sets quote and reply audience on X targets only", () => {
    const post = makeSimplePostWrite({
      caption: "Hot take",
      connections: applyTwitterPostOptions([x, threads], {
        quotePost: "https://x.com/wiz/status/1234567890123456789",
        replyRestriction: "mentioned",
      }),
    });
    expect(post.targets[0]?.settings).toEqual({
      platform: "TWITTER",
      values: {
        replyRestriction: "mentioned",
        quoteTweetId: "https://x.com/wiz/status/1234567890123456789",
      },
    });
    expect(post.targets[1]?.settings.platform).toBe("THREADS");
  });

  it("turns an existing quote post into an Article", () => {
    const [connection] = applyTwitterPostOptions(
      [
        {
          ...x,
          settings: {
            platform: "TWITTER",
            values: { replyRestriction: "following", quoteTweetId: "123" },
          },
        },
      ],
      { articleTitle: "  Long read  " }
    );
    expect(connection?.settings).toEqual({
      platform: "TWITTER",
      values: {
        replyRestriction: "everyone",
        quoteTweetId: "",
        format: "article",
        articleTitle: "Long read",
      },
    });
  });

  it("leaves targets untouched without X options", () => {
    expect(applyTwitterPostOptions([threads], {})).toEqual([threads]);
  });

  it.each([
    [[threads], { quotePost: "123" }, "at least one X account"],
    [[x], { quotePost: "https://evil.test/status/1" }, "X post ID"],
    [[x], { articleTitle: " " }, "cannot be empty"],
    [[x], { articleTitle: "A", quotePost: "123" }, "cannot quote"],
    [
      [x],
      { articleTitle: "A", replyRestriction: "following" },
      "only available",
    ],
  ] as const)("rejects %j with %j", (connections, options, message) => {
    expect(() => applyTwitterPostOptions(connections, options)).toThrow(
      message
    );
  });
});

it.each([
  "ONLY_ME",
  "FRIENDS",
  "private",
])("never downgrades %s to a public Page post", (privacy) => {
  expect(() =>
    makeSimplePostWrite({
      caption: "Private",
      intent: "publish_now",
      connections: [{ id: "connection_aaaaaaaaaaaa", platform: "FACEBOOK" }],
      privacy,
    })
  ).toThrow("public");
});

it.each([
  "FRIENDS",
  "ONLY_ME",
] as const)("preserves %s on explicit and implicit drafts", (privacy) => {
  const input = {
    caption: "Private",
    connections: [{ id: "connection_aaaaaaaaaaaa", platform: "FACEBOOK" }],
    privacy,
  };
  for (const intent of ["draft", undefined] as const) {
    expect(
      makeSimplePostWrite({ ...input, intent }).targets[0]?.settings
    ).toEqual({ platform: "FACEBOOK", values: { privacy } });
  }
  expect(() =>
    makeSimplePostWrite({ ...input, scheduledAt: "2027-01-01T00:00:00.000Z" })
  ).toThrow("public");
});

it("retains the CLI group ID across runtimes and separates workspaces and keys", async () => {
  const id = await submissionGroupId("workspace_a", "operation");
  expect(id).toBe("post_group_uh5paqfXCUSq");
  expect(Schema.is(PostGroupId)(id)).toBe(true);
  expect(await submissionGroupId("workspace_a", "other")).not.toBe(id);
  expect(await submissionGroupId("workspace_b", "operation")).not.toBe(id);
});

describe("TikTok consent", () => {
  const post = {
    caption: "Film",
    connections: [{ id: "creator", platform: "TIKTOK" }],
  };
  it.each([
    undefined,
    "PUBLIC",
    "SELF_ONLy",
  ])("rejects unselected or invalid audience %s", (privacy) => {
    expect(() => makeSimplePostWrite({ ...post, privacy })).toThrow(
      "TikTok privacy"
    );
  });
  it("starts with interactions off for an explicitly chosen audience", () => {
    expect(
      makeSimplePostWrite({ ...post, privacy: "SELF_ONLY" }).targets[0]
        ?.settings.values
    ).toEqual({
      privacy: "SELF_ONLY",
      allowComments: false,
      allowDuet: false,
      allowStitch: false,
      promotionContent: "NONE",
    });
  });
});
