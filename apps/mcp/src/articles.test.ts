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
  const destinationChoices = vi.fn(ok);
  const configureDestination = vi.fn(ok);
  Reflect.set(api, "client", {
    articles,
    cmsConnections: { list: sites, destinationChoices, configureDestination },
  });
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
    const cms = { connectionId: "site" };
    const params = { workspaceId: "ws", id: "site" };
    await success("list_cms_destination_choices", "accounts:write", cms);
    expect(destinationChoices).toHaveBeenLastCalledWith({ params, query: {} });
    await success("list_cms_destination_choices", "accounts:write", {
      ...cms,
      collectionId: "collection",
    });
    expect(destinationChoices).toHaveBeenLastCalledWith({
      params,
      query: { collectionId: "collection" },
    });
    await success("list_cms_destination_choices", "accounts:write", {
      ...cms,
      wixTerms: "tags",
      offset: 50,
    });
    expect(destinationChoices).toHaveBeenLastCalledWith({
      params,
      query: { wixTerms: "tags", offset: 50 },
    });
    const configure = "configure_cms_destination";
    for (const destination of [
      {
        provider: "shopify",
        blogId: "gid://shopify/Blog/7",
        authorName: "Editor",
      },
      { provider: "wix", memberId: "member" },
      {
        provider: "webflow",
        collectionId: "collection",
        bodyField: "rich",
        imageField: "cover",
      },
    ]) {
      await success(configure, "accounts:write", { ...cms, destination });
      expect(configureDestination).toHaveBeenLastCalledWith({
        params,
        payload: destination,
      });
    }
    const destination = { provider: "wix", memberId: "member" };
    for (const invalid of [
      { ...cms, destination, workspaceId: "other" },
      { ...cms, destination: { ...destination, authorName: "extra" } },
      {
        ...cms,
        destination: { provider: "webflow", collectionId: "collection" },
      },
      {
        ...cms,
        destination: { provider: "shopify", blogId: "blog", authorName: " " },
      },
    ]) {
      expect((await call(configure, invalid)).isError).toBe(true);
    }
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
    const wix = {
      ...payload,
      idempotencyKey: "wix-send",
      options: {
        provider: "wix",
        status: "published",
        categoryIds: ["713b0221-bbd2-4b1d-b881-8ef70d2afed0"],
        tagIds: ["ee1b1df3-14e3-4ae1-9e55-3f7cb93b5f1b"],
      },
    };
    await success("publish_article", "posts:write", { id, ...wix });
    expect(articles.publish).toHaveBeenLastCalledWith({
      params: { workspaceId: "ws", id },
      payload: wix,
    });
    expect(
      (
        await call("publish_article", {
          id,
          ...wix,
          options: { ...wix.options, tagIds: ["invalid"] },
        })
      ).isError
    ).toBe(true);
    expect(articles.publish).toHaveBeenCalledTimes(2);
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
    expect((await call(configure, { ...cms, destination })).isError).toBe(true);
    expect(configureDestination).toHaveBeenCalledTimes(3);
    expect((await call(name, reconcile)).isError).toBe(true);
    expect(articles.reconcile).toHaveBeenCalledTimes(1);
  } finally {
    await client.close();
    await server.close();
  }
});
