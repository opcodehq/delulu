import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Effect } from "effect";
import { expect, it, vi } from "vitest";
import { DeluluApiClient } from "./api-client.js";
import { registerDeluluTools } from "./server.js";

it("scopes channel tools by workspace and rejects malformed schedules before delivery", async () => {
  const api = new DeluluApiClient("https://api.test", "fixture", {
    workspaceId: "ws",
    signal: new AbortController().signal,
  });
  const result = () => Effect.succeed({ data: [] });
  const messages = {
    list: vi.fn(result),
    get: vi.fn(result),
    create: vi.fn(result),
    save: vi.fn(result),
    send: vi.fn(result),
    edit: vi.fn(result),
    cancel: vi.fn(result),
    retry: vi.fn(result),
    resolve: vi.fn(result),
  };
  const destinations = { list: vi.fn(result), addDestination: vi.fn(result) };
  Reflect.set(api, "client", {
    channelMessages: messages,
    channelDestinations: destinations,
  });
  const authorize = vi.fn(() => api);
  const server = new McpServer({ name: "test", version: "1" });
  registerDeluluTools(server, authorize);
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "1" });
  await Promise.all([server.connect(a), client.connect(b)]);
  try {
    const call = (name: string, args: Record<string, unknown>) =>
      client.callTool({ name, arguments: args });
    const success = async (
      name: string,
      scope: string,
      args: Record<string, unknown>
    ) => {
      expect((await call(name, args)).isError).not.toBe(true);
      expect(authorize).toHaveBeenLastCalledWith(expect.anything(), scope);
    };
    await success("list_channel_destinations", "accounts:read", {});
    await success("add_channel_destination", "accounts:write", {
      connectionId: "bot",
      chatId: "@launchnews",
      threadId: 4,
    });
    expect(destinations.addDestination).toHaveBeenCalledWith({
      params: { workspaceId: "ws", id: "bot" },
      payload: { chatId: "@launchnews", threadId: 4 },
    });
    await success("list_channel_messages", "posts:read", { cursor: "page" });
    expect(messages.list).toHaveBeenCalledWith({
      params: { workspaceId: "ws" },
      query: { cursor: "page" },
    });
    const id = "draft";
    await success("get_channel_message", "posts:read", { id });
    const content = { text: "Release", format: "markdown", media: [] };
    await success("create_channel_message", "posts:write", {
      content,
      idempotencyKey: "draft",
    });
    await success("save_channel_message", "posts:write", {
      id,
      content,
      expectedVersion: 1,
    });
    const selection = {
      id,
      expectedVersion: 2,
      destinationIds: ["one", "two"],
      idempotencyKey: "send",
    };
    const send = { ...selection, options: { silent: true } };
    const scheduledAt = "2030-08-10T15:00:00Z";
    const name = "send_channel_message";
    for (const invalid of [
      { scheduleAt: scheduledAt },
      { workspaceId: "other" },
      { id: ".." },
      { scheduledAt: "tomorrow" },
      { destinationIds: [] },
      { options: { silent: "yes" } },
    ]) {
      expect((await call(name, { ...send, ...invalid })).isError).toBe(true);
    }
    await success(name, "posts:write", { ...send, scheduledAt });
    expect(messages.send).toHaveBeenCalledExactlyOnceWith({
      params: { workspaceId: "ws", id },
      payload: {
        expectedVersion: 2,
        destinationIds: ["one", "two"],
        idempotencyKey: "send",
        options: { silent: true },
        scheduledAt,
      },
    });
    await success("edit_channel_message", "posts:write", selection);
    const delivery = { id, deliveryId: "receipt" };
    for (const action of ["cancel", "retry"] as const) {
      await success(action + "_channel_delivery", "posts:write", delivery);
      expect(messages[action]).toHaveBeenCalledWith({
        params: { workspaceId: "ws", ...delivery },
      });
    }
    expect(
      (await call("resolve_channel_delivery", { ...delivery, outcome: "sent" }))
        .isError
    ).toBe(true);
    await success("resolve_channel_delivery", "posts:write", {
      ...delivery,
      outcome: "sent",
      remoteMessageId: "123",
    });
    expect(messages.resolve).toHaveBeenCalledExactlyOnceWith({
      params: { workspaceId: "ws", ...delivery },
      payload: { outcome: "sent", remoteMessageId: "123" },
    });
    await success("add_channel_destination", "accounts:write", {
      connectionId: "discord",
      chatId: "123456789012345678",
    });
    expect(destinations.addDestination).toHaveBeenLastCalledWith({
      params: { workspaceId: "ws", id: "discord" },
      payload: { chatId: "123456789012345678" },
    });
    await success("resolve_channel_delivery", "posts:write", {
      ...delivery,
      outcome: "sent",
      remoteMessageId: "1234567890123456789",
    });
    expect(messages.resolve).toHaveBeenLastCalledWith({
      params: { workspaceId: "ws", ...delivery },
      payload: { outcome: "sent", remoteMessageId: "1234567890123456789" },
    });
    await success("add_channel_destination", "accounts:write", {
      connectionId: "slack",
      chatId: "C0123456789",
    });
    expect(destinations.addDestination).toHaveBeenLastCalledWith({
      params: { workspaceId: "ws", id: "slack" },
      payload: { chatId: "C0123456789" },
    });
    await success("resolve_channel_delivery", "posts:write", {
      ...delivery,
      outcome: "sent",
      remoteMessageId: "1734567890.123456",
    });
    expect(messages.resolve).toHaveBeenLastCalledWith({
      params: { workspaceId: "ws", ...delivery },
      payload: { outcome: "sent", remoteMessageId: "1734567890.123456" },
    });
  } finally {
    await client.close();
    await server.close();
  }
});
