import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Effect } from "effect";
import { expect, it, vi } from "vitest";
import { DeluluApiClient } from "./api-client.js";
import { registerAccountTools } from "./tools/accounts.js";

it("keeps Instagram automation permissions opt-in through connect_account", async () => {
  const mint = vi.fn(() =>
    Effect.succeed({ url: "https://instagram.test/auth", expiresIn: 600 })
  );
  const client = new DeluluApiClient("https://api.test", "token");
  Reflect.set(client, "client", { connections: { mint } });
  const server = new McpServer({ name: "test", version: "1" });
  const authorize = vi.fn(() => client);
  registerAccountTools(server, authorize);
  const [a, b] = InMemoryTransport.createLinkedPair();
  const mcp = new Client({ name: "test", version: "1" });
  await Promise.all([server.connect(a), mcp.connect(b)]);
  try {
    for (const includeAutomations of [undefined, true]) {
      authorize.mockClear();
      const result = await mcp.callTool({
        name: "connect_account",
        arguments: {
          platform: "INSTAGRAM",
          workspaceId: "workspace_test",
          includeAutomations,
        },
      });
      expect(result.isError).not.toBe(true);
      expect(authorize).toHaveBeenCalledExactlyOnceWith(
        expect.anything(),
        "accounts:write"
      );
      expect(mint).toHaveBeenLastCalledWith({
        params: { platform: "INSTAGRAM", workspaceId: "workspace_test" },
        payload: {
          client: "mcp",
          includeInsights: true,
          includeAutomations: includeAutomations ?? false,
        },
      });
    }
  } finally {
    await mcp.close();
    await server.close();
  }
});
