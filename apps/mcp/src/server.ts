import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { DeluluApiClient } from "./api-client.ts";
import type { ClientSource } from "./tool-client.ts";
import { registerAccountTools } from "./tools/accounts.ts";
import { registerArticleTools } from "./tools/articles.ts";
import { registerChannelTools } from "./tools/channels.ts";
import { registerMediaTools } from "./tools/media.ts";
import { registerPostTools } from "./tools/posts.ts";
import { registerSetupTools } from "./tools/setup.ts";
import { registerStatsTools } from "./tools/stats.ts";
import { registerWebhookTools } from "./tools/webhooks.ts";

export function createServer(apiUrl: string, apiKey: string) {
  const server = new McpServer({
    name: "Delulu Social",
    version: "1.0.0",
  });

  registerDeluluTools(
    server,
    ({ signal }) => new DeluluApiClient(apiUrl, apiKey, { signal })
  );

  return server;
}

export function registerDeluluTools(server: McpServer, client: ClientSource) {
  registerPostTools(server, client);
  registerArticleTools(server, client);
  registerChannelTools(server, client);
  registerAccountTools(server, client);
  registerStatsTools(server, client);
  registerSetupTools(server, client);
  registerMediaTools(server, client);
  registerWebhookTools(server, client);
}
