import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { afterEach, expect, it, vi } from "vitest";
import { DeluluApiClient } from "./api-client.js";
import { registerPostTools } from "./tools/posts.js";

const post = {
  id: "post_aaaaaaaaaaaa",
  workspaceId: "ws",
  status: "draft",
  source: "api",
  externalSubmissionId: null,
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
  groups: [],
  targets: [],
};
const page = { data: [post], offset: 0, limit: 1, total: 2 };

afterEach(() => {
  vi.unstubAllGlobals();
});

async function fixture() {
  const urls: URL[] = [];
  let response: unknown = page;
  vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
    urls.push(new URL(new Request(input, init).url));
    return Promise.resolve(Response.json(response));
  });
  const api = new DeluluApiClient("https://api.test", "test", {
    workspaceId: "ws",
    signal: new AbortController().signal,
  });
  const server = new McpServer({ name: "test", version: "1" });
  registerPostTools(server, api);
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "1" });
  await Promise.all([server.connect(a), client.connect(b)]);
  return {
    urls,
    api,
    reply(value: unknown) {
      response = value;
    },
    delivery(args: Record<string, unknown>) {
      return client.callTool({ name: "get_delivery", arguments: args });
    },
    list(args: Record<string, unknown>) {
      return client.callTool({
        name: "list_posts",
        arguments: { limit: 1, ...args },
      });
    },
    async close() {
      await client.close();
      await server.close();
    },
  };
}

it("translates legacy post states and resumes filtered pages", async () => {
  const f = await fixture();
  try {
    for (const [status, expected] of [
      ["SAVED", "draft"],
      ["PROCESSING", "publishing"],
      ["pending_review", "pending_review"],
    ]) {
      f.reply({ ...page, data: [{ ...post, status: expected }] });
      const result = await f.list({ status });
      expect(f.urls.at(-1)?.searchParams.get("status")).toBe(expected);
      expect(result.content).toEqual([
        { type: "text", text: expect.stringContaining('"nextCursor": "1"') },
      ]);
    }
    f.reply({ ...page, offset: 1, total: 1, data: [] });
    const last = await f.list({ cursor: "1" });
    expect(f.urls.at(-1)?.searchParams.get("offset")).toBe("1");
    expect(last.content).toEqual([
      { type: "text", text: expect.stringContaining('"nextCursor": null') },
    ]);
  } finally {
    await f.close();
  }
});

it("rejects unsupported filters and invalid pagination before HTTP", async () => {
  const f = await fixture();
  try {
    for (const args of [
      { status: "DELETED" },
      { limit: 101 },
      { limit: 0 },
      { limit: 1.5 },
      { cursor: "-1" },
      { cursor: "1e2" },
      { cursor: "9007199254740992" },
      { workspaceId: "other" },
    ]) {
      expect((await f.list(args)).isError).toBe(true);
    }
    expect(f.urls).toHaveLength(0);
  } finally {
    await f.close();
  }
});

it("withholds mismatched pages and posts and stops before editing a foreign draft", async () => {
  const f = await fixture();
  try {
    const foreign = { ...post, workspaceId: "foreign" };
    for (const value of [
      { ...page, data: [foreign] },
      { ...page, offset: 1 },
      { ...page, data: [{ ...post, status: "failed" }] },
    ]) {
      f.reply(value);
      const result = await f.list({ status: "SAVED" });
      expect(result.isError).toBe(true);
      expect(JSON.stringify(result)).not.toContain(post.id);
    }
    f.reply({ ...post, id: "post_bbbbbbbbbbbb" });
    await expect(f.api.getPost(post.id)).rejects.toThrow("does not match");
    f.reply(foreign);
    await expect(f.api.updatePost(post.id, {})).rejects.toThrow(
      "does not match"
    );
    expect(f.urls).toHaveLength(5);
    f.reply(post);
    expect(await f.api.getPost(post.id)).toMatchObject(post);
  } finally {
    await f.close();
  }
});

it("isolates one delivery and refuses a replaced or ambiguous target", async () => {
  const f = await fixture();
  const selection = { postId: post.id, revisionId: "revision", targetId: "t" };
  const target = {
    id: "t",
    revisionId: "revision",
    groupId: "g",
    connectionId: "connection_x",
    settings: { platform: "TWITTER", values: { replyRestriction: "everyone" } },
    status: "published",
    scheduledAt: null,
    platformPostId: "123",
    platformPostUrl: null,
    postedAt: post.updatedAt,
    error: null,
    attempts: 1,
  };
  const published = {
    ...post,
    selectedRevisionId: "revision",
    status: "published",
    targets: [
      target,
      { ...target, id: "sibling", connectionId: "private_account" },
    ],
  };
  try {
    f.reply(published);
    const result = await f.delivery(selection);
    expect(result.isError).not.toBe(true);
    expect(JSON.stringify(result)).not.toContain("private_account");
    expect(f.urls).toHaveLength(1);
    for (const patch of [
      { workspaceId: "foreign" },
      { selectedRevisionId: "replaced" },
      { targets: [target, target] },
      { targets: [{ ...target, revisionId: "old" }] },
    ]) {
      f.reply({ ...published, ...patch });
      const rejected = await f.delivery({ ...selection, includeMetrics: true });
      expect(rejected.isError).toBe(true);
      expect(JSON.stringify(rejected)).not.toContain("connection_x");
    }
    expect(f.urls).toHaveLength(5);
  } finally {
    await f.close();
  }
});
