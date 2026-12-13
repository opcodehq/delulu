import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { type ClientSource, resolveClient } from "../tool-client.ts";

export function registerStatsTools(server: McpServer, client: ClientSource) {
  server.tool(
    "get_insights",
    "Get Bluesky, Facebook Pages, Farcaster, Google Business Profile, Instagram, LinkedIn, Pinterest, Threads, TikTok, X or YouTube metrics, reporting dates and top posts for a connected account. Missing values are null.",
    {
      connectionId: z
        .string()
        .min(1)
        .describe("Connected account ID from list_accounts"),
      workspaceId: z.string().optional().describe("Workspace ID"),
      windowDays: z.number().int().min(1).max(90).default(30),
    },
    async (params, extra) => {
      const result = await resolveClient(
        client,
        extra,
        "stats:read"
      ).getInsights(params);
      return {
        content: [{ type: "text" as const, text: JSON.stringify(result) }],
      };
    }
  );
  server.tool(
    "get_usage",
    "Get current usage statistics (posts, accounts, storage)",
    { workspaceId: z.string().optional().describe("Workspace ID") },
    async (params, extra) => {
      const result = await resolveClient(client, extra, "stats:read").getUsage(
        params.workspaceId
      );
      return {
        content: [
          { type: "text" as const, text: JSON.stringify(result, null, 2) },
        ],
      };
    }
  );

  server.tool(
    "get_subscription",
    "Get current subscription and plan info",
    { workspaceId: z.string().optional().describe("Workspace ID") },
    async (params, extra) => {
      const result = await resolveClient(
        client,
        extra,
        "stats:read"
      ).getSubscription(params.workspaceId);
      return {
        content: [
          { type: "text" as const, text: JSON.stringify(result, null, 2) },
        ],
      };
    }
  );
}
