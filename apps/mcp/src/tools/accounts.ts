import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { type ClientSource, resolveClient } from "../tool-client.ts";

const country = /^[A-Z]{2}$/;

export function registerAccountTools(server: McpServer, client: ClientSource) {
  server.tool(
    "list_accounts",
    "List connected social media accounts",
    {
      workspaceId: z.string().optional().describe("Workspace ID"),
      limit: z.number().int().min(1).max(100).optional(),
      offset: z.number().int().nonnegative().optional(),
    },
    async (params, extra) => {
      const result = await resolveClient(
        client,
        extra,
        "accounts:read"
      ).listAccounts(params.workspaceId, params.limit, params.offset);
      return {
        content: [
          { type: "text" as const, text: JSON.stringify(result, null, 2) },
        ],
      };
    }
  );

  server.tool(
    "list_pinterest_destinations",
    "List Pinterest boards, or sections when boardId is supplied. Pass the bookmark for the next page.",
    {
      id: z.string(),
      workspaceId: z.string().optional(),
      boardId: z.string().optional(),
      bookmark: z.string().optional(),
    },
    async ({ id, workspaceId, ...query }, extra) => {
      const result = await resolveClient(
        client,
        extra,
        "accounts:read"
      ).pinterestDestinations(id, query, workspaceId);
      return {
        content: [{ type: "text" as const, text: JSON.stringify(result) }],
      };
    }
  );
  server.tool(
    "get_tiktok_creator",
    "Read the selected creator’s current TikTok privacy options, interaction restrictions and video duration limit before composing a post.",
    {
      id: z.string().min(1).describe("TikTok connection ID from list_accounts"),
      workspaceId: z.string().optional(),
    },
    async ({ id, workspaceId }, extra) => {
      const creator = await resolveClient(
        client,
        extra,
        "accounts:read"
      ).tiktokCreatorInfo(id, workspaceId);
      return {
        content: [{ type: "text" as const, text: JSON.stringify(creator) }],
      };
    }
  );
  server.tool(
    "list_youtube_categories",
    "List assignable video categories for a connected YouTube channel and country",
    {
      id: z.string().describe("YouTube connection ID from list_accounts"),
      workspaceId: z.string().optional(),
      regionCode: z
        .string()
        .regex(country)
        .describe("Two-letter country code, such as US"),
    },
    async ({ id, workspaceId, regionCode }, extra) => {
      const categories = await resolveClient(
        client,
        extra,
        "accounts:read"
      ).youtubeCategories(id, regionCode, workspaceId);
      return {
        content: [{ type: "text" as const, text: JSON.stringify(categories) }],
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
