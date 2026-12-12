import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { type ClientSource, resolveClient } from "../tool-client.ts";

export function registerAccountTools(server: McpServer, client: ClientSource) {
  server.tool(
    "list_accounts",
    "List connected social media accounts",
    { workspaceId: z.string().optional().describe("Workspace ID") },
    async (params, extra) => {
      const result = await resolveClient(
        client,
        extra,
        "accounts:read"
      ).listAccounts(params.workspaceId);
      return {
        content: [
          { type: "text" as const, text: JSON.stringify(result, null, 2) },
        ],
      };
    }
  );

  server.tool(
    "get_account",
    "Get details of a connected social media account",
    {
      id: z.string().describe("Account ID"),
      workspaceId: z.string().optional().describe("Workspace ID"),
    },
    async (params, extra) => {
      const result = await resolveClient(
        client,
        extra,
        "accounts:read"
      ).getAccount(params.id, params.workspaceId);
      return {
        content: [
          { type: "text" as const, text: JSON.stringify(result, null, 2) },
        ],
      };
    }
  );

  server.tool(
    "connect_account",
    "Start a social account connection and return the provider authorization URL",
    {
      platform: z.string().describe("Supported social platform"),
      workspaceId: z.string().optional().describe("Workspace ID"),
      includeInsights: z.boolean().optional().default(true),
      includeAutomations: z
        .boolean()
        .optional()
        .default(false)
        .describe(
          "Request Instagram comment and message access for existing automations"
        ),
    },
    async (params, extra) => {
      const result = await resolveClient(
        client,
        extra,
        "accounts:write"
      ).connectAccount(params.platform, {
        workspaceId: params.workspaceId,
        includeInsights: params.includeInsights,
        includeAutomations: params.includeAutomations,
      });
      return {
        content: [
          { type: "text" as const, text: JSON.stringify(result, null, 2) },
        ],
      };
    }
  );
}
