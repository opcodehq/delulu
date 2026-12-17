import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import {
  type ClientSource,
  resolveClient,
  type ToolScope,
} from "../tool-client.ts";

const workspaceId = z.string().min(1).optional();
const id = z.string().min(1).describe("Draft ID from list_channel_messages");
const deliveryId = z
  .string()
  .min(1)
  .describe("Delivery ID from get_channel_message");
const expectedVersion = z
  .number()
  .int()
  .positive()
  .describe("Exact saved draftVersion");
const idempotencyKey = z
  .string()
  .min(1)
  .max(100)
  .describe("Keep the same key for an identical request after a lost response");
const selection = {
  workspaceId,
  id,
  expectedVersion,
  idempotencyKey,
  destinationIds: z.array(z.string().min(1)).min(1).max(20),
};
const content = z
  .object({
    text: z.string().max(40_000),
    format: z.enum(["plain_text", "markdown"]),
    media: z
      .array(
        z
          .object({
            id: z.string().min(1),
            altText: z.string().optional(),
            thumbnailMediaId: z.string().optional(),
            thumbnailTimestamp: z.number().nonnegative().optional(),
          })
          .strict()
      )
      .max(10),
    replyToMessageId: z.string().min(1).optional(),
  })
  .strict();
const result = (value: unknown) => ({
  content: [{ type: "text" as const, text: JSON.stringify(value) }],
});
export function registerChannelTools(server: McpServer, client: ClientSource) {
  const authorized = (
    extra: { signal: AbortSignal },
    scope: NonNullable<ToolScope>,
    workspace?: string
  ) => resolveClient(client, extra, scope).channels(workspace);
  server.registerTool(
    "list_channel_destinations",
    {
      description:
        "List verified destinations and connected channel accounts without credentials.",
      inputSchema: z.object({ workspaceId }).strict(),
    },
    async (params, extra) => {
      const api = await authorized(extra, "accounts:read", params.workspaceId);
      return result(await api.destinations());
    }
  );
  server.registerTool(
    "add_channel_destination",
    {
      description:
        "Verify a destination for an existing connection with user approval. Use a Telegram chat and optional topic ID or a Discord or Slack channel ID string.",
      inputSchema: z
        .object({
          workspaceId,
          connectionId: z.string().min(1),
          chatId: z.string().min(1),
          threadId: z.number().int().positive().optional(),
        })
        .strict(),
    },
    async ({ workspaceId: workspace, connectionId, ...body }, extra) => {
      const api = await authorized(extra, "accounts:write", workspace);
      return result(await api.addDestination(connectionId, body));
    }
  );
  server.registerTool(
    "list_channel_messages",
    {
      description:
        "List outbound drafts and receipts, using nextCursor for further pages.",
      inputSchema: z
        .object({ workspaceId, cursor: z.string().min(1).max(200).optional() })
        .strict(),
    },
    async (params, extra) => {
      const api = await authorized(extra, "posts:read", params.workspaceId);
      return result(await api.list(params.cursor));
    }
  );
  server.registerTool(
    "get_channel_message",
    {
      description:
        "Read a channel draft, saved version and delivery outcomes per destination.",
      inputSchema: z.object({ workspaceId, id }).strict(),
    },
    async (params, extra) => {
      const api = await authorized(extra, "posts:read", params.workspaceId);
      return result(await api.get(params.id));
    }
  );
  server.registerTool(
    "create_channel_message",
    {
      description:
        "Create a local channel draft. Use an empty media array for text only.",
      inputSchema: z.object({ workspaceId, idempotencyKey, content }).strict(),
    },
    async ({ workspaceId: workspace, ...body }, extra) => {
      const api = await authorized(extra, "posts:write", workspace);
      return result(await api.create(body));
    }
  );
  server.registerTool(
    "save_channel_message",
    {
      description:
        "Save a new draft revision. Previously selected deliveries retain their original content.",
      inputSchema: z
        .object({ workspaceId, id, expectedVersion, content })
        .strict(),
    },
    async ({ workspaceId: workspace, id: messageId, ...body }, extra) => {
      const api = await authorized(extra, "posts:write", workspace);
      return result(await api.save(messageId, body));
    }
  );
  server.registerTool(
    "send_channel_message",
    {
      description:
        "Queue a saved revision only after explicit approval of destinations, content and time. Omitting scheduledAt sends immediately. Inspect every receipt.",
      inputSchema: z
        .object({
          ...selection,
          scheduledAt: z.string().datetime({ offset: true }).optional(),
          options: z
            .object({
              silent: z.boolean().optional(),
              disableLinkPreview: z.boolean().optional(),
            })
            .strict(),
        })
        .strict(),
    },
    async ({ workspaceId: workspace, id: messageId, ...body }, extra) => {
      const api = await authorized(extra, "posts:write", workspace);
      return result(await api.send(messageId, body));
    }
  );
  server.registerTool(
    "edit_channel_message",
    {
      description:
        "Apply an approved saved revision to confirmed remote deliveries. This changes live content.",
      inputSchema: z.object(selection).strict(),
    },
    async ({ workspaceId: workspace, id: messageId, ...body }, extra) => {
      const api = await authorized(extra, "posts:write", workspace);
      return result(await api.edit(messageId, body));
    }
  );
  for (const action of ["cancel", "retry"] as const) {
    server.registerTool(
      action + "_channel_delivery",
      {
        description:
          action === "cancel"
            ? "Cancel one queued delivery with user approval."
            : "Retry one confirmed failure with user approval. Never retry an uncertain delivery.",
        inputSchema: z.object({ workspaceId, id, deliveryId }).strict(),
      },
      async (params, extra) => {
        const api = await authorized(extra, "posts:write", params.workspaceId);
        return result(await api[action](params.id, params.deliveryId));
      }
    );
  }
  server.registerTool(
    "resolve_channel_delivery",
    {
      description:
        "Record the outcome only after a human verifies the exact revision at the destination. Sent requires remoteMessageId. Leave uncertain deliveries unresolved.",
      inputSchema: z
        .object({
          workspaceId,
          id,
          deliveryId,
          outcome: z.enum(["sent", "not_sent"]),
          remoteMessageId: z.string().min(1).optional(),
        })
        .strict(),
    },
    async (
      { workspaceId: workspace, id: messageId, deliveryId: receipt, ...body },
      extra
    ) => {
      const api = await authorized(extra, "posts:write", workspace);
      return result(await api.resolve(messageId, receipt, body));
    }
  );
}
