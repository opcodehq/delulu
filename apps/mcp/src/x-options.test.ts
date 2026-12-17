import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Effect } from "effect";
import { describe, expect, it, vi } from "vitest";
import { DeluluApiClient } from "./api-client.js";
import { registerPostTools } from "./tools/posts.js";

const workspaceId = "workspace_aaaaaaaaaaaa";
const threads = { id: "connection_threads00001", platform: "THREADS" };
const x = { id: "connection_twitter0001", platform: "TWITTER" };
const linkedin = { id: "connection_linkedin001", platform: "LINKEDIN" };

const farcaster = { id: "connection_farcaster001", platform: "FARCASTER" };
const bluesky = { id: "connection_bluesky0001", platform: "BLUESKY" };
const facebook = { id: "connection_facebook0001", platform: "FACEBOOK" };
const snapchat = { id: "connection_snapchat001", platform: "SNAPCHAT" };
const pinterest = { id: "connection_pinterest001", platform: "PINTEREST" };
const tiktok = { id: "connection_tiktok00001", platform: "TIKTOK" };
const youtube = { id: "connection_youtube0001", platform: "YOUTUBE" };
const skyPost = {
  uri: "at://did:plc:u5cwb2mwiv2bfq53cjufe6yn/app.bsky.feed.post/example",
  cid: "bafyreig2fjxi3rptqdgylg7e5hmjl6mcke7rn2b6cugzlqq3i4zu6rq52q",
};
const fakeApi = (targets: readonly unknown[] = [], draft: object = {}) => {
  const create = vi.fn(
    (request: { params: { workspaceId: string }; payload: unknown }) =>
      Effect.succeed({ id: "post_aaaaaaaaaaaa", ...request.params })
  );
  const update = vi.fn(
    (request: { params: { workspaceId: string }; payload: unknown }) =>
      Effect.succeed({ id: "post_aaaaaaaaaaaa", ...request.params })
  );
  const blueskyPost = vi.fn(() =>
    Effect.succeed({
      post: skyPost,
      root: skyPost,
      handle: "example.test",
      text: "Source",
    })
  );
  const api = {
    connections: {
      blueskyPost,
      list: () =>
        Effect.succeed({
          data: [
            threads,
            x,
            linkedin,
            facebook,
            bluesky,
            farcaster,
            youtube,
            pinterest,
            snapchat,
            tiktok,
          ],
          get total() {
            return this.data.length;
          },
          offset: 0,
          limit: 100,
        }),
    },
    posts: {
      create,
      update,
      get: () =>
        Effect.succeed({
          workspaceId,
          id: "post_aaaaaaaaaaaa",
          groups: [
            {
              id: "default",
              isDefault: true,
              segments: [{ text: "Saved body", media: [] }],
            },
          ],
          targets,
          ...draft,
        }),
    },
  };
  const client = new DeluluApiClient("https://api.test", "token");
  Reflect.set(client, "client", api);
  return { client, create, update, blueskyPost };
};

const targetSettings = (request: unknown) =>
  (
    request as {
      payload: { targets: { connectionId: string; settings: unknown }[] };
    }
  ).payload.targets.map(({ connectionId, settings }) => ({
    connectionId,
    settings,
  }));

const connectTools = async (client: DeluluApiClient) => {
  const server = new McpServer({ name: "test", version: "1.0.0" });
  registerPostTools(server, client);
  const [serverTransport, clientTransport] =
    InMemoryTransport.createLinkedPair();
  const mcp = new Client({ name: "test-client", version: "1.0.0" });
  await Promise.all([
    server.connect(serverTransport),
    mcp.connect(clientTransport),
  ]);
  return mcp;
};

it("requires a complete, repeatable delivery plan when submitting for review", async () => {
  const { client, create } = fakeApi();
  const tools = await connectTools(client);
  const submit = (args: Record<string, unknown>) =>
    tools.callTool({
      name: "submit_post_for_review",
      arguments: {
        workspaceId,
        socialProviderIds: [x.id],
        content: [{ order: 0, name: "Post", text: "Review me" }],
        idempotencyKey: "review-1",
        intent: "schedule",
        ...args,
      },
    });
  try {
    for (const args of [
      {},
      { intent: "draft" },
      { intent: "publish_now", scheduledAt: 2_000_000_000 },
      { intent: "publish_now", socialProviderIds: [] },
      { intent: "publish_now", idempotencyKey: "" },
    ]) {
      expect((await submit(args)).isError).toBe(true);
    }
    expect(create).not.toHaveBeenCalled();
    for (let attempt = 0; attempt < 2; attempt++) {
      expect((await submit({ scheduledAt: 2_000_000_000 })).isError).not.toBe(
        true
      );
    }
    expect(create.mock.calls[0]).toEqual(create.mock.calls[1]);
    expect(create.mock.calls[0]?.[0]).toMatchObject({
      payload: {
        externalSubmissionId: "review-1",
        submitForReview: true,
        intent: "schedule",
        targets: [{ scheduledAt: "2033-05-18T03:33:20.000Z" }],
      },
    });
    expect(
      (await submit({ intent: "publish_now", idempotencyKey: "review-2" }))
        .isError
    ).not.toBe(true);
    expect(create.mock.calls[2]?.[0]).toMatchObject({
      payload: {
        submitForReview: true,
        intent: "publish_now",
        targets: [{ scheduledAt: null }],
      },
    });
  } finally {
    await tools.close();
  }
});

it("sends the same keyed post on reconnect and keeps different workspaces independent", async () => {
  const { client, create } = fakeApi();
  const args = {
    idempotencyKey: "post-run-1",
    socialProviderIds: [x.id],
    content: [{ order: 0, name: "Post", text: "Original" }],
    intent: "publish_now",
  };
  for (const workspace of [
    workspaceId,
    workspaceId,
    "workspace_bbbbbbbbbbbb",
  ]) {
    const tools = await connectTools(client);
    try {
      expect(
        (
          await tools.callTool({
            name: "create_post",
            arguments: { ...args, workspaceId: workspace },
          })
        ).isError
      ).toBeFalsy();
    } finally {
      await tools.close();
    }
  }
  const requests = create.mock.calls.map(
    ([request]) =>
      request as {
        payload: { externalSubmissionId: string; groups: { id: string }[] };
      }
  );
  expect(requests[0]?.payload.externalSubmissionId).toBe(args.idempotencyKey);
  expect(requests[1]).toEqual(requests[0]);
  expect(requests[2]?.payload.groups[0]?.id).not.toBe(
    requests[0]?.payload.groups[0]?.id
  );
});

it("MCP scopes Threads controls and clears the preview without losing saved audience or topic", async () => {
  const values = {
    replyControl: "mentioned",
    topicTag: "Nature",
    previewLink: "https://example.test/story",
  };
  const saved = {
    connectionId: threads.id,
    groupId: "default",
    settings: { platform: "THREADS", values },
  };
  const { client, create, update } = fakeApi([saved]);
  const tools = await connectTools(client);
  try {
    const args = {
      workspaceId,
      content: [
        { order: 0, name: "First", text: "Hello", media: [] },
        { order: 1, name: "Next", text: "More", media: [] },
      ],
      socialProviderIds: [threads.id, x.id],
      threads: values,
    };
    expect(
      (await tools.callTool({ name: "create_post", arguments: args })).isError
    ).toBeFalsy();
    const targets = targetSettings(create.mock.calls[0]?.[0]);
    expect(targets[0]?.settings).toEqual(saved.settings);
    expect(targets[1]?.settings).toEqual({
      platform: "TWITTER",
      values: { replyRestriction: "everyone" },
    });
    expect(
      (
        await tools.callTool({
          name: "update_post",
          arguments: {
            workspaceId,
            id: "post_aaaaaaaaaaaa",
            threads: { previewLink: null },
          },
        })
      ).isError
    ).toBeFalsy();
    expect(targetSettings(update.mock.calls[0]?.[0])[0]?.settings).toEqual({
      platform: "THREADS",
      values: { replyControl: "mentioned", topicTag: "Nature" },
    });
    for (const invalid of [
      { socialProviderIds: [x.id] },
      { threads: { topicTag: "a.b" } },
      { threads: { previewLink: "https://user:password@example.test/" } },
      {
        content: [
          { ...args.content[0], media: [{ id: "media_aaaaaaaaaaaa" }] },
        ],
      },
    ]) {
      expect(
        (
          await tools.callTool({
            name: "create_post",
            arguments: { ...args, ...invalid },
          })
        ).isError
      ).toBe(true);
    }
    expect(create).toHaveBeenCalledTimes(1);
    const submitted = await tools.callTool({
      name: "submit_post_for_review",
      arguments: {
        ...args,
        intent: "schedule",
        scheduledAt: 2_051_222_400,
        idempotencyKey: "trees-review",
      },
    });
    expect(submitted.isError).toBeFalsy();
    expect(create.mock.calls[1]?.[0]).toMatchObject({
      payload: {
        submitForReview: true,
        intent: "schedule",
        groups: [{ segments: [{ text: "Hello" }, { text: "More" }] }],
      },
    });
    expect(targetSettings(create.mock.calls[1]?.[0])[0]?.settings).toEqual(
      saved.settings
    );
  } finally {
    await tools.close();
  }
});

describe("MCP X options", () => {
  it("keeps polls on X targets during review and removes only the poll on edit", async () => {
    const poll = { options: ["Trees", "Flowers"], durationMinutes: 45 };
    const values = { replyRestriction: "subscribers", poll };
    const saved = {
      connectionId: x.id,
      groupId: "default",
      settings: { platform: "TWITTER", values },
    };
    const { client, create, update } = fakeApi([saved]);
    const tools = await connectTools(client);
    try {
      const args = {
        workspaceId,
        idempotencyKey: "poll-1",
        intent: "publish_now",
        socialProviderIds: [x.id, linkedin.id],
        content: [{ name: "Poll", order: 0, text: "Which?", media: [] }],
        x: values,
      };
      expect(
        (
          await tools.callTool({
            name: "submit_post_for_review",
            arguments: args,
          })
        ).isError
      ).toBeFalsy();
      const targets = targetSettings(create.mock.calls[0]?.[0]);
      expect(targets[0]?.settings).toEqual(saved.settings);
      expect(targets[1]?.settings).not.toHaveProperty("values.poll");
      expect(
        (
          await tools.callTool({
            name: "update_post",
            arguments: {
              workspaceId,
              id: "post_aaaaaaaaaaaa",
              x: { poll: null },
            },
          })
        ).isError
      ).toBeFalsy();
      expect(targetSettings(update.mock.calls[0]?.[0])[0]?.settings).toEqual({
        platform: "TWITTER",
        values: { replyRestriction: "subscribers" },
      });
      for (const bad of [
        { x: { ...values, quotePost: "123" } },
        { x: { poll: { ...poll, options: ["one"] } } },
        {
          content: [
            { ...args.content[0], media: [{ id: "media_aaaaaaaaaaaa" }] },
          ],
        },
      ]) {
        expect(
          (
            await tools.callTool({
              name: "create_post",
              arguments: { ...args, ...bad },
            })
          ).isError
        ).toBe(true);
      }
      expect(create).toHaveBeenCalledTimes(1);
    } finally {
      await tools.close();
    }
  });
  it("sends an X parent only to X and rejects conflicting quotes", async () => {
    const { client, create } = fakeApi();
    const tools = await connectTools(client);
    const args = {
      workspaceId,
      content: [{ order: 0, name: "Post", text: "Response", media: [] }],
      socialProviderIds: [x.id, linkedin.id],
      x: { replyToPost: "1987654321098765432" },
    };
    try {
      expect(
        (await tools.callTool({ name: "create_post", arguments: args })).isError
      ).toBeFalsy();
      expect(targetSettings(create.mock.calls[0]?.[0])).toEqual([
        {
          connectionId: x.id,
          settings: {
            platform: "TWITTER",
            values: {
              replyRestriction: "everyone",
              replyToTweetId: "1987654321098765432",
            },
          },
        },
        {
          connectionId: linkedin.id,
          settings: { platform: "LINKEDIN", values: { visibility: "PUBLIC" } },
        },
      ]);
      expect(
        (
          await tools.callTool({
            name: "create_post",
            arguments: { ...args, x: { ...args.x, quotePost: "123" } },
          })
        ).isError
      ).toBe(true);
      expect(create).toHaveBeenCalledTimes(1);
    } finally {
      await tools.close();
    }
  });
  it("create_post quotes from X targets only", async () => {
    const { client, create } = fakeApi();
    const mcp = await connectTools(client);
    const result = await mcp.callTool({
      name: "create_post",
      arguments: {
        workspaceId,
        content: [{ order: 0, name: "Post", text: "Quoting", media: [] }],
        socialProviderIds: [x.id, linkedin.id],
        x: {
          quotePost: "https://x.com/wiz/status/1234567890123456789",
          replyRestriction: "following",
        },
      },
    });
    expect(result.isError).toBeFalsy();
    expect(targetSettings(create.mock.calls[0]?.[0])).toEqual([
      {
        connectionId: x.id,
        settings: {
          platform: "TWITTER",
          values: {
            replyRestriction: "following",
            quoteTweetId: "https://x.com/wiz/status/1234567890123456789",
          },
        },
      },
      {
        connectionId: linkedin.id,
        settings: { platform: "LINKEDIN", values: { visibility: "PUBLIC" } },
      },
    ]);
  });

  it("create_post publishes an Article title as an X Article", async () => {
    const { client, create } = fakeApi();
    const mcp = await connectTools(client);
    await mcp.callTool({
      name: "create_post",
      arguments: {
        workspaceId,
        content: [{ order: 0, name: "Post", text: "Body", media: [] }],
        socialProviderIds: [x.id],
        x: { articleTitle: "Long read" },
      },
    });
    expect(targetSettings(create.mock.calls[0]?.[0])[0]?.settings).toEqual({
      platform: "TWITTER",
      values: {
        replyRestriction: "everyone",
        quoteTweetId: "",
        format: "article",
        articleTitle: "Long read",
      },
    });
  });

  it("create_post reports X options without an X target as a tool error", async () => {
    const { client, create } = fakeApi();
    const mcp = await connectTools(client);
    const result = await mcp.callTool({
      name: "create_post",
      arguments: {
        workspaceId,
        content: [{ order: 0, name: "Post", text: "Body", media: [] }],
        socialProviderIds: [linkedin.id],
        x: { quotePost: "123" },
      },
    });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toContain("at least one X account");
    expect(create).not.toHaveBeenCalled();
  });

  it("pins a reply for review and lets the editor explicitly remove only the parent", async () => {
    const parent = "1987654321098765432";
    const saved = {
      platform: "TWITTER",
      values: { replyRestriction: "following", replyToTweetId: parent },
    };
    const { client, create, update } = fakeApi([
      { connectionId: x.id, groupId: "default", settings: saved },
    ]);
    const tools = await connectTools(client);
    try {
      const review = await tools.callTool({
        name: "submit_post_for_review",
        arguments: {
          workspaceId,
          idempotencyKey: "reply-1",
          intent: "publish_now",
          socialProviderIds: [x.id],
          content: [
            { name: "Reply", order: 0, text: "More details", media: [] },
          ],
          x: { replyRestriction: "following", replyToPost: parent },
        },
      });
      expect(review.isError).toBeFalsy();
      expect(targetSettings(create.mock.calls[0]?.[0])[0]?.settings).toEqual(
        saved
      );
      const clear = await tools.callTool({
        name: "update_post",
        arguments: {
          workspaceId,
          id: "post_aaaaaaaaaaaa",
          x: { replyToPost: null },
        },
      });
      expect(clear.isError).toBeFalsy();
      expect(targetSettings(update.mock.calls[0]?.[0])[0]?.settings).toEqual({
        platform: "TWITTER",
        values: { replyRestriction: "following" },
      });
    } finally {
      await tools.close();
    }
  });

  it("update_post keeps saved target settings and applies X changes", async () => {
    const saved = {
      platform: "TWITTER",
      values: {
        replyRestriction: "mentioned",
        quoteTweetId: "1234567890123456789",
      },
    };
    const { client, update } = fakeApi([
      { connectionId: x.id, settings: saved, scheduledAt: null },
    ]);
    await client.updatePost("post_aaaaaaaaaaaa", { workspaceId });
    expect(targetSettings(update.mock.calls[0]?.[0])).toEqual([
      { connectionId: x.id, settings: saved },
    ]);

    await client.updatePost("post_aaaaaaaaaaaa", {
      workspaceId,
      x: { replyRestriction: "everyone" },
    });
    expect(targetSettings(update.mock.calls[1]?.[0])).toEqual([
      {
        connectionId: x.id,
        settings: {
          platform: "TWITTER",
          values: {
            replyRestriction: "everyone",
            quoteTweetId: "1234567890123456789",
          },
        },
      },
    ]);
  });
});

it("MCP sends explicit Page Story settings and rejects a mixed feed audience", async () => {
  const { client, create } = fakeApi();
  const mcp = await connectTools(client);
  try {
    const args = {
      workspaceId,
      story: true,
      socialProviderIds: [facebook.id],
      content: [
        {
          order: 0,
          name: "Story",
          text: "",
          media: [{ id: "media_aaaaaaaaaaaa" }],
        },
      ],
    };
    const result = await mcp.callTool({ name: "create_post", arguments: args });
    expect(result.isError).not.toBe(true);
    expect(targetSettings(create.mock.calls[0][0])).toEqual([
      {
        connectionId: facebook.id,
        settings: {
          platform: "FACEBOOK",
          values: { privacy: "PUBLIC", shareToStory: true },
        },
      },
    ]);
    const rejected = await mcp.callTool({
      name: "create_post",
      arguments: { ...args, socialProviderIds: [facebook.id, x.id] },
    });
    expect(rejected.isError).toBe(true);
    expect(create).toHaveBeenCalledTimes(1);
  } finally {
    await mcp.close();
  }
});

it("MCP selects, preserves and clears Farcaster channels only on cast targets", async () => {
  const saved = {
    connectionId: farcaster.id,
    groupId: "default",
    scheduledAt: null,
    settings: { platform: "FARCASTER", values: { channelId: "garden" } },
  };
  const { client, create, update } = fakeApi([saved], { draftVersion: 3 });
  const mcp = await connectTools(client);
  try {
    const args = {
      workspaceId,
      socialProviderIds: [farcaster.id],
      content: [{ order: 0, name: "Cast", text: "Garden", media: [] }],
      farcasterChannel: "garden",
    };
    expect(
      (await mcp.callTool({ name: "create_post", arguments: args })).isError
    ).toBeFalsy();
    expect(targetSettings(create.mock.calls[0][0])[0]?.settings).toEqual(
      saved.settings
    );
    for (const change of [
      { socialProviderIds: [x.id] },
      { farcasterChannel: " " },
    ]) {
      expect(
        (
          await mcp.callTool({
            name: "create_post",
            arguments: { ...args, ...change },
          })
        ).isError
      ).toBe(true);
    }
    expect(create).toHaveBeenCalledTimes(1);
    for (const edit of [{}, { farcasterChannel: null }]) {
      const result = await mcp.callTool({
        name: "update_post",
        arguments: { workspaceId, id: "post_aaaaaaaaaaaa", ...edit },
      });
      expect(result.isError).toBeFalsy();
    }
    expect(targetSettings(update.mock.calls[0][0])[0]?.settings).toEqual(
      saved.settings
    );
    expect(targetSettings(update.mock.calls[1][0])[0]?.settings).toEqual({
      platform: "FARCASTER",
      values: {},
    });
  } finally {
    await mcp.close();
  }
});

it("MCP writes Bluesky languages and rejects duplicate tags", async () => {
  const { client, create } = fakeApi();
  const mcp = await connectTools(client);
  try {
    const args = {
      workspaceId,
      blueskyLanguages: ["hi", "en"],
      socialProviderIds: [bluesky.id],
      content: [{ order: 0, name: "Greeting", text: "Hello", media: [] }],
    };
    const result = await mcp.callTool({ name: "create_post", arguments: args });
    expect(result.isError).not.toBe(true);
    expect(targetSettings(create.mock.calls[0][0])).toEqual([
      {
        connectionId: bluesky.id,
        settings: { platform: "BLUESKY", values: { languages: ["hi", "en"] } },
      },
    ]);
    const invalid = await mcp.callTool({
      name: "create_post",
      arguments: { ...args, blueskyLanguages: ["en", "EN"] },
    });
    expect(invalid.isError).toBe(true);
    expect(create).toHaveBeenCalledTimes(1);
  } finally {
    await mcp.close();
  }
});

it("updates, preserves and removes a video cover through the scoped post tool", async () => {
  const video = "media_aaaaaaaaaaaa";
  const image = "media_bbbbbbbbbbbb";
  const { client, update } = fakeApi(
    [
      {
        connectionId: youtube.id,
        groupId: "default",
        scheduledAt: null,
        settings: {
          platform: "YOUTUBE",
          values: { privacy: "PRIVATE", madeForKids: true },
        },
      },
    ],
    {
      groups: [
        {
          id: "default",
          isDefault: true,
          segments: [
            {
              text: "Film",
              media: [{ id: video, thumbnailMediaId: image, altText: "Sun" }],
            },
          ],
        },
      ],
    }
  );
  const mcp = await connectTools(client);
  try {
    const edit = (fields: object) =>
      mcp.callTool({
        name: "update_post",
        arguments: {
          workspaceId,
          id: "post_aaaaaaaaaaaa",
          content: [
            {
              name: "Video",
              order: 0,
              text: "Film",
              media: [{ id: video, ...fields }],
            },
          ],
        },
      });
    for (const [fields, expected] of [
      [{}, { thumbnailMediaId: image }],
      [{ thumbnailTimestamp: 0 }, { thumbnailTimestamp: 0 }],
      [{ clearCover: true }, {}],
    ] as const) {
      expect((await edit(fields)).isError).toBeFalsy();
      const { payload } = update.mock.calls.at(-1)![0] as {
        payload: { groups: { segments: { media: unknown[] }[] }[] };
      };
      expect(payload.groups[0]!.segments[0]!.media).toEqual([
        { id: video, altText: "Sun", ...expected },
      ]);
    }
    expect(
      (await edit({ clearCover: true, thumbnailTimestamp: 0 })).isError
    ).toBe(true);
    expect((await edit({ thumbnailTimestamp: -1 })).isError).toBe(true);
    expect(update).toHaveBeenCalledTimes(3);
  } finally {
    await mcp.close();
  }
});

it("edits the current YouTube draft without flattening custom content or resetting disclosure", async () => {
  const values = {
    privacy: "PRIVATE",
    madeForKids: true,
    containsSyntheticMedia: true,
    hasPaidProductPlacement: true,
    category: { regionCode: "US", id: "27" },
  };
  const groups = [
    {
      id: "main",
      isDefault: true,
      segments: [
        { text: "First", media: [] },
        { text: "Second", media: [], delayMinutes: 5 },
      ],
    },
    {
      id: "video",
      isDefault: false,
      segments: [
        {
          text: "Film",
          title: "Festival",
          tags: ["News"],
          media: [
            {
              id: "media_aaaaaaaaaaaa",
              thumbnailMediaId: "media_bbbbbbbbbbbb",
              altText: "Sun",
            },
          ],
        },
      ],
    },
  ];
  const draftTargets = [
    {
      connectionId: youtube.id,
      groupId: "video",
      scheduledAt: "2033-12-31T00:00:00.000Z",
      settings: { platform: "YOUTUBE", values },
    },
  ];
  const { client, update } = fakeApi(
    [{ connectionId: x.id, scheduledAt: null }],
    { groups, draftTargets, draftVersion: 9 }
  );
  const mcp = await connectTools(client);
  try {
    const args = { workspaceId, id: "post_aaaaaaaaaaaa" };
    const result = await mcp.callTool({
      name: "update_post",
      arguments: { ...args, youtube: { category: null } },
    });
    expect(result.isError).toBeFalsy();
    const payload = (update.mock.calls[0]?.[0] as { payload: unknown }).payload;
    expect(payload).toMatchObject({
      expectedDraftVersion: 9,
      groups,
      targets: [
        {
          ...draftTargets[0],
          settings: {
            platform: "YOUTUBE",
            values: {
              privacy: "PRIVATE",
              madeForKids: true,
              containsSyntheticMedia: true,
              hasPaidProductPlacement: true,
            },
          },
        },
      ],
    });
    expect(JSON.stringify(payload)).not.toContain("category");
    const cleared = await mcp.callTool({
      name: "update_post",
      arguments: { ...args, youtube: { hasPaidProductPlacement: null } },
    });
    expect(cleared.isError).toBeFalsy();
    expect(JSON.stringify(update.mock.calls[1])).not.toContain(
      "hasPaidProductPlacement"
    );
    const invalid = await mcp.callTool({
      name: "update_post",
      arguments: {
        ...args,
        youtube: { category: { regionCode: "USA", id: "27" } },
      },
    });
    expect(invalid.isError).toBe(true);
    expect(update).toHaveBeenCalledTimes(2);
  } finally {
    await mcp.close();
  }
});

it("creates YouTube metadata and validates visibility before a mixed-target write", async () => {
  const { client, create } = fakeApi();
  const mcp = await connectTools(client);
  const segment = {
    text: "Summer",
    title: "Festival",
    tags: ["Film"],
    media: [
      { id: "media_aaaaaaaaaaaa", thumbnailMediaId: "media_bbbbbbbbbbbb" },
    ],
  };
  const youtubeOptions = {
    privacy: "PRIVATE",
    madeForKids: false,
    containsSyntheticMedia: true,
    hasPaidProductPlacement: true,
    category: { regionCode: "US", id: "27" },
  };
  const args = {
    workspaceId,
    socialProviderIds: [youtube.id, x.id],
    content: [{ order: 0, name: "Video", ...segment }],
    youtube: youtubeOptions,
  };
  try {
    const response = await mcp.callTool({
      name: "create_post",
      arguments: args,
    });
    expect(response.isError).toBeFalsy();
    expect(create.mock.calls[0]?.[0]).toMatchObject({
      payload: {
        groups: [{ segments: [segment] }],
        targets: [
          {
            connectionId: youtube.id,
            settings: { platform: "YOUTUBE", values: youtubeOptions },
          },
          {
            connectionId: x.id,
            settings: {
              platform: "TWITTER",
              values: { replyRestriction: "everyone" },
            },
          },
        ],
      },
    });
    for (const invalid of [
      { privacyStatus: "PUBLIC" },
      { socialProviderIds: [x.id] },
      { youtube: { privacy: "PRIVTE" } },
    ]) {
      const rejected = await mcp.callTool({
        name: "create_post",
        arguments: { ...args, ...invalid },
      });
      expect(rejected.isError).toBe(true);
    }
    expect(create).toHaveBeenCalledTimes(1);
  } finally {
    await mcp.close();
  }
});

it("pins the resolved Bluesky quote only on matching targets and clears it independently", async () => {
  const reference = { kind: "quote", post: skyPost, root: skyPost };
  const { client, create, update, blueskyPost } = fakeApi([
    {
      connectionId: bluesky.id,
      scheduledAt: null,
      settings: {
        platform: "BLUESKY",
        values: {
          card: { uri: "https://example.test", title: "Saved" },
          reference,
          languages: ["hi"],
        },
      },
    },
  ]);
  const mcp = await connectTools(client);
  try {
    const link = "https://bsky.app/profile/example.test/post/example";
    const args = {
      workspaceId,
      content: [{ order: 0, name: "Post", text: "Caption" }],
      socialProviderIds: [x.id, bluesky.id],
      blueskyCard: { uri: "https://example.test", title: "New" },
      blueskyReference: { kind: "quote", link: link + "?share=1" },
    };
    const created = await mcp.callTool({
      name: "create_post",
      arguments: args,
    });
    expect(created.isError).toBeFalsy();
    expect(blueskyPost).toHaveBeenCalledExactlyOnceWith({
      params: { workspaceId, id: bluesky.id },
      query: { link },
    });
    expect(targetSettings(create.mock.calls[0]?.[0])).toMatchObject([
      { connectionId: x.id, settings: { platform: "TWITTER" } },
      {
        connectionId: bluesky.id,
        settings: {
          platform: "BLUESKY",
          values: { card: args.blueskyCard, reference },
        },
      },
    ]);
    const changed = await mcp.callTool({
      name: "update_post",
      arguments: {
        workspaceId,
        id: "post_aaaaaaaaaaaa",
        blueskyCard: null,
        blueskyReference: null,
      },
    });
    expect(changed.isError).toBeFalsy();
    expect(targetSettings(update.mock.calls[0]?.[0])).toEqual([
      {
        connectionId: bluesky.id,
        settings: { platform: "BLUESKY", values: { languages: ["hi"] } },
      },
    ]);
    const invalid = await mcp.callTool({
      name: "create_post",
      arguments: { ...args, socialProviderIds: [x.id] },
    });
    expect(invalid.isError).toBe(true);
    expect(blueskyPost).toHaveBeenCalledOnce();
    expect(create).toHaveBeenCalledOnce();
  } finally {
    await mcp.close();
  }
});

it.each([
  "card",
  "poll",
  "reshareOf",
  "mentions",
] as const)("MCP limits LinkedIn %s to LinkedIn and preserves a restricted audience on edits", async (field) => {
  const values = {
    visibility: field === "poll" ? "LOGGED_IN" : "CONNECTIONS",
    disableResharing: true,
    [field]:
      field === "mentions"
        ? [{ name: "Saved", urn: "urn:li:person:ABC", start: 0 }]
        : field === "reshareOf"
          ? "urn:li:share:42"
          : field === "poll"
            ? { question: "Day?", options: ["Mon", "Tue"], duration: "ONE_DAY" }
            : { uri: "https://example.test/news", title: "News" },
  };
  const saved = {
    connectionId: linkedin.id,
    groupId: "default",
    settings: { platform: "LINKEDIN", values },
  };
  const { client, create, update } = fakeApi([saved]);
  const tools = await connectTools(client);
  try {
    const args = {
      workspaceId,
      content: [{ order: 0, name: "Post", text: "Saved body", media: [] }],
      socialProviderIds: [linkedin.id, x.id],
      linkedin: values,
    };
    expect(
      (await tools.callTool({ name: "create_post", arguments: args })).isError
    ).toBeFalsy();
    const targets = targetSettings(create.mock.calls[0]?.[0]);
    expect(targets[0]?.settings).toEqual(saved.settings);
    expect(targets[1]?.settings).not.toHaveProperty("values.disableResharing");
    expect(targets[1]?.settings).not.toHaveProperty("values." + field);
    expect(
      (
        await tools.callTool({
          name: "update_post",
          arguments: {
            workspaceId,
            id: "post_aaaaaaaaaaaa",
            linkedin: { disableResharing: false },
          },
        })
      ).isError
    ).toBeFalsy();
    expect(targetSettings(update.mock.calls[0]?.[0])[0]?.settings).toEqual({
      platform: "LINKEDIN",
      values: { ...values, disableResharing: false },
    });
    expect(
      (
        await tools.callTool({
          name: "update_post",
          arguments: {
            workspaceId,
            id: "post_aaaaaaaaaaaa",
            linkedin: { [field]: null },
          },
        })
      ).isError
    ).toBeFalsy();
    expect(targetSettings(update.mock.calls[1]?.[0])[0]?.settings).toEqual({
      platform: "LINKEDIN",
      values: { visibility: values.visibility, disableResharing: true },
    });
    expect(
      (
        await tools.callTool({
          name: "create_post",
          arguments: { ...args, socialProviderIds: [x.id] },
        })
      ).isError
    ).toBe(true);
    expect(create).toHaveBeenCalledTimes(1);
  } finally {
    await tools.close();
  }
});

it("binds Pinterest options to one account and never reuses a section across boards", async () => {
  const values = {
    boardId: "222",
    boardSectionId: "333",
    destinationLink: "https://example.test",
  };
  const { client, create, update } = fakeApi([
    {
      connectionId: pinterest.id,
      groupId: "default",
      settings: { platform: "PINTEREST", values },
    },
  ]);
  const tools = await connectTools(client);
  try {
    const args = {
      workspaceId,
      content: [
        {
          order: 0,
          name: "Pin",
          text: "Markets",
          title: "Trip",
          media: [{ id: "media_aaaaaaaaaaaa", altText: "Fruit" }],
        },
      ],
      socialProviderIds: [linkedin.id, pinterest.id],
      pinterest: values,
    };
    expect(
      (await tools.callTool({ name: "create_post", arguments: args })).isError
    ).toBeFalsy();
    expect(targetSettings(create.mock.calls[0]?.[0])).toEqual([
      {
        connectionId: linkedin.id,
        settings: { platform: "LINKEDIN", values: { visibility: "PUBLIC" } },
      },
      {
        connectionId: pinterest.id,
        settings: { platform: "PINTEREST", values },
      },
    ]);
    for (const change of [{ boardId: "999" }, { destinationLink: null }]) {
      expect(
        (
          await tools.callTool({
            name: "update_post",
            arguments: {
              id: "post_aaaaaaaaaaaa",
              workspaceId,
              pinterest: change,
            },
          })
        ).isError
      ).toBeFalsy();
    }
    expect(targetSettings(update.mock.calls[0]?.[0])[0]?.settings).toEqual({
      platform: "PINTEREST",
      values: { boardId: "999", destinationLink: values.destinationLink },
    });
    expect(targetSettings(update.mock.calls[1]?.[0])[0]?.settings).toEqual({
      platform: "PINTEREST",
      values: { boardId: "222", boardSectionId: "333" },
    });
    expect(
      (
        await tools.callTool({
          name: "create_post",
          arguments: { ...args, socialProviderIds: [linkedin.id] },
        })
      ).isError
    ).toBe(true);
    expect(create).toHaveBeenCalledOnce();
  } finally {
    await tools.close();
  }
});

it("requires explicit TikTok audience and opt-ins before writing", async () => {
  const { client, create } = fakeApi();
  const mcp = await connectTools(client);
  const args = {
    workspaceId,
    socialProviderIds: [tiktok.id],
    content: [
      {
        order: 0,
        name: "Video",
        text: "Film",
        media: [{ id: "media_aaaaaaaaaaaa" }],
      },
    ],
  };
  try {
    for (const options of [
      {},
      { tiktok: { privacy: "SELF_ONLY", promotionContent: "PAID" } },
      { tiktok: { privacy: "PUBLIC" } },
      { socialProviderIds: [x.id], tiktok: { allowDuet: true } },
    ]) {
      expect(
        (
          await mcp.callTool({
            name: "create_post",
            arguments: { ...args, ...options },
          })
        ).isError
      ).toBe(true);
    }
    expect(create).not.toHaveBeenCalled();
    const choices = {
      privacy: "MUTUAL_FOLLOW_FRIENDS",
      allowStitch: true,
      isAigc: true,
      promotionContent: "BOTH",
    };
    expect(
      (
        await mcp.callTool({
          name: "create_post",
          arguments: { ...args, tiktok: choices },
        })
      ).isError
    ).toBeFalsy();
    expect(create.mock.calls[0]?.[0]).toMatchObject({
      payload: {
        targets: [
          {
            connectionId: tiktok.id,
            settings: {
              platform: "TIKTOK",
              values: { ...choices, allowDuet: false, allowComments: false },
            },
          },
        ],
      },
    });
  } finally {
    await mcp.close();
  }
});

it("binds Spotlight locale to Snapchat on create and edit", async () => {
  const settings = { platform: "SNAPCHAT", values: { locale: "fr_CA" } };
  const { client, create, update } = fakeApi([
    { connectionId: snapchat.id, groupId: "default", settings },
  ]);
  const tools = await connectTools(client);
  try {
    const args = {
      workspaceId,
      content: [
        {
          order: 0,
          name: "Film",
          text: "Markets",
          media: [{ id: "media_aaaaaaaaaaaa" }],
        },
      ],
      socialProviderIds: [linkedin.id, snapchat.id],
      snapchatLocale: "fr_CA",
    };
    expect(
      (await tools.callTool({ name: "create_post", arguments: args })).isError
    ).toBeFalsy();
    expect(targetSettings(create.mock.calls[0]?.[0])).toEqual([
      {
        connectionId: linkedin.id,
        settings: { platform: "LINKEDIN", values: { visibility: "PUBLIC" } },
      },
      { connectionId: snapchat.id, settings },
    ]);
    expect(
      (
        await tools.callTool({
          name: "update_post",
          arguments: {
            workspaceId,
            id: "post_aaaaaaaaaaaa",
            snapchatLocale: "en_IN",
          },
        })
      ).isError
    ).toBeFalsy();
    expect(targetSettings(update.mock.calls[0]?.[0])[0]?.settings).toEqual({
      platform: "SNAPCHAT",
      values: { locale: "en_IN" },
    });
    for (const change of [
      { snapchatLocale: "bad" },
      { socialProviderIds: [linkedin.id] },
    ]) {
      expect(
        (
          await tools.callTool({
            name: "create_post",
            arguments: { ...args, ...change },
          })
        ).isError
      ).toBe(true);
    }
    expect(create).toHaveBeenCalledOnce();
    expect(
      (
        await tools.callTool({
          name: "submit_post_for_review",
          arguments: {
            ...args,
            idempotencyKey: "spotlight-review",
            intent: "publish_now",
          },
        })
      ).isError
    ).toBeFalsy();
    expect(targetSettings(create.mock.calls[1]?.[0])).toEqual(
      targetSettings(create.mock.calls[0]?.[0])
    );
    expect(create.mock.calls[1]?.[0]).toMatchObject({
      payload: { submitForReview: true },
    });
  } finally {
    await tools.close();
  }
});
