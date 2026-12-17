import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Effect } from "effect";
import { expect, it, vi } from "vitest";
import { DeluluApiClient } from "./api-client.js";
import { registerStatsTools } from "./tools/stats.js";

it("binds channel insights to the workspace grant and checks stats access on every call", async () => {
  const reporting = {
    workspaceId: "workspace_a",
    connectionId: "channel",
    windowDays: 30,
  };
  let response = reporting;
  const insights = vi.fn(() =>
    Effect.succeed({
      reporting: response,
      current: { totals: { impressions: 0, reach: null } },
    })
  );
  const api = new DeluluApiClient("https://api.test", "test", {
    workspaceId: "workspace_a",
    signal: new AbortController().signal,
  });
  Reflect.set(api, "client", { analytics: { insights } });
  const server = new McpServer({ name: "test", version: "1" });
  const authorize = vi.fn(() => api);
  registerStatsTools(server, authorize);
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "1" });
  await Promise.all([server.connect(a), client.connect(b)]);
  try {
    const run = (workspaceId: string, windowDays = 30) =>
      client.callTool({
        name: "get_insights",
        arguments: { connectionId: "channel", workspaceId, windowDays },
      });
    expect((await run("workspace_a")).isError).not.toBe(true);
    expect(insights).toHaveBeenCalledExactlyOnceWith({
      params: { workspaceId: "workspace_a", connectionId: "channel" },
      query: { windowDays: 30 },
    });
    expect((await run("workspace_b")).isError).toBe(true);
    expect(authorize).toHaveBeenCalledTimes(2);
    expect(authorize).toHaveBeenLastCalledWith(expect.anything(), "stats:read");
    expect((await run("workspace_a", 91)).isError).toBe(true);
    expect(insights).toHaveBeenCalledTimes(1);
    for (const mismatch of [
      { workspaceId: "workspace_b" },
      { connectionId: "other-channel" },
      { windowDays: 7 },
    ]) {
      response = { ...reporting, ...mismatch };
      const rejected = await run("workspace_a");
      expect(rejected.isError).toBe(true);
      expect(JSON.stringify(rejected)).not.toContain("impressions");
    }
    response = reporting;
    expect((await run("workspace_a")).isError).not.toBe(true);
  } finally {
    await client.close();
    await server.close();
  }
});
