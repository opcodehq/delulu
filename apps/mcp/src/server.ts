import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { DeluluApiClient } from "./api-client.js";
import type { ClientSource } from "./tool-client.js";
import { registerAccountTools } from "./tools/accounts.js";
import { registerMediaTools } from "./tools/media.js";
import { registerPostTools } from "./tools/posts.js";
import { registerSetupTools } from "./tools/setup.js";
import { registerStatsTools } from "./tools/stats.js";

export function createServer(apiUrl: string, apiKey: string) {
  const server = new McpServer({
    name: "Delulu Social",
    version: "1.0.0",
  });

  const client = new DeluluApiClient(apiUrl, apiKey);
  registerDeluluTools(server, client);

  return server;
}

export function registerDeluluTools(server: McpServer, client: ClientSource) {
  registerPostTools(server, client);
  registerAccountTools(server, client);
  registerStatsTools(server, client);
  registerSetupTools(server, client);
  registerMediaTools(server, client);
}
