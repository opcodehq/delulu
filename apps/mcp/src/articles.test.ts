import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Effect } from "effect";
import { expect, it, vi } from "vitest";
import { DeluluApiClient } from "./api-client.js";
import { registerDeluluTools } from "./server.js";

it("checks CMS scopes on each invocation and binds recovery to the authorized article", async () => {
  const api = new DeluluApiClient("https://api.test", "test", {
    workspaceId: "ws",
    signal: new AbortController().signal,
  });
  const ok = () => Effect.succeed({ data: [] });
  const articles = {
    list: vi.fn(ok),
    get: vi.fn(ok),
    create: vi.fn(ok),
    save: vi.fn(ok),
    publish: vi.fn(ok),
    cancel: vi.fn(ok),
    retry: vi.fn(ok),
    reconcile: vi.fn(ok),
  };
  const sites = vi.fn(ok);
  Reflect.set(api, "client", { articles, cmsConnections: { list: sites } });
  const server = new McpServer({ name: "test", version: "1" });
  let revoked = false;
  const authorize = vi.fn(() => {
    if (revoked) {
      throw new Error("revoked");
    }
    return api;
  });
  registerDeluluTools(server, authorize);
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "1" });
  await Promise.all([server.connect(a), client.connect(b)]);
  try {
    const call = (name: string, args: Record<string, unknown> = {}) =>
      client.callTool({ name, arguments: args });
    const success = async (
      name: string,
      scope: string,
      args: Record<string, unknown> = {}
    ) => {
      expect((await call(name, args)).isError).not.toBe(true);
      expect(authorize).toHaveBeenLastCalledWith(expect.anything(), scope);
    };
    await success("list_cms_connections", "accounts:read");
    expect(sites).toHaveBeenCalledWith({ params: { workspaceId: "ws" } });
    await success("list_articles", "posts:read", { cursor: "page" });
    expect(articles.list).toHaveBeenCalledWith({
      params: { workspaceId: "ws" },
      query: { cursor: "page" },
    });
    const id = "draft";
    await success("get_article", "posts:read", { id });
    const content = {
      title: "Launch",
      document: {
        version: 1,
        blocks: [
          { type: "paragraph", children: [{ type: "text", text: "Hi" }] },
        ],
      },
    };
    await success("create_article", "posts:write", {
      content,
      idempotencyKey: "first",
    });
    await success("save_article", "posts:write", {
      id,
      expectedVersion: 1,
      content,
    });
    const payload = {
      connectionId: "cms",
      expectedVersion: 2,
      idempotencyKey: "send",
      operation: "update",
      options: { status: "draft", provider: "webflow" },
    };
    await success("publish_article", "posts:write", { id, ...payload });
    expect(articles.publish).toHaveBeenCalledWith({
      params: { workspaceId: "ws", id },
      payload,
    });
    expect(
      (
        await call("publish_article", {
          id,
          ...payload,
          options: { status: "draft", provider: "bad" },
        })
      ).isError
    ).toBe(true);
    expect(
      (
        await call("publish_article", {
          id,
          ...payload,
          scheduleAt: "2030-01-01T12:00:00Z",
        })
      ).isError
    ).toBe(true);
    expect(articles.publish).toHaveBeenCalledTimes(1);
    const target = { id, publicationId: "pub" };
    for (const action of ["cancel", "retry"] as const) {
      await success(action + "_article_publication", "posts:write", target);
      expect(articles[action]).toHaveBeenCalledWith({
        params: { workspaceId: "ws", ...target },
      });
    }
    const reconcile = { ...target, remoteId: "123" };
    const name = "reconcile_article_publication";
    await success(name, "posts:write", reconcile);
    expect(articles.reconcile).toHaveBeenCalledWith({
      params: { workspaceId: "ws", ...target },
      payload: { remoteId: "123" },
    });
    expect(
      (await call(name, { ...reconcile, workspaceId: "other" })).isError
    ).toBe(true);
    revoked = true;
    expect((await call(name, reconcile)).isError).toBe(true);
    expect(articles.reconcile).toHaveBeenCalledTimes(1);
  } finally {
    await client.close();
    await server.close();
  }
});
