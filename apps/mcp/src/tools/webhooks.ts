import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { type ClientSource, resolveClient } from "../tool-client.ts";

const subscription = {
  workspaceId: z.string().min(1).optional(),
  eventType: z.enum(["post.completed", "analytics.completed"]),
};
const cursor = z.string().min(1).max(512).optional();
const eventId = z.string().min(1).describe("Event ID from list_webhook_events");
const result = (value: unknown) => ({
  content: [{ type: "text" as const, text: JSON.stringify(value) }],
});
export function registerWebhookTools(server: McpServer, client: ClientSource) {
  server.tool(
    "list_webhook_events",
    "List accepted completion events. Pass nextCursor as cursor to continue.",
    { ...subscription, cursor },
    async (params, extra) => {
      const api = await resolveClient(client, extra, "webhooks:read").webhooks(
        params.eventType,
        params.workspaceId
      );
      return result(await api.events(params.cursor));
    }
  );
  server.tool(
    "list_webhook_attempts",
    "Check delivery status for an event. Pass nextCursor as cursor to continue.",
    { ...subscription, eventId, cursor },
    async (params, extra) => {
      const api = await resolveClient(client, extra, "webhooks:read").webhooks(
        params.eventType,
        params.workspaceId
      );
      return result(await api.attempts(params.eventId, params.cursor));
    }
  );
  server.tool(
    "replay_webhook_attempt",
    "Resend a failed delivery to the original endpoint only after explicit user confirmation. Check for later successes first. Acceptance does not confirm delivery.",
    {
      ...subscription,
      eventId,
      attemptId: z.string().min(1),
      confirm: z.literal(true),
    },
    async (params, extra) => {
      const api = await resolveClient(client, extra, "webhooks:write").webhooks(
        params.eventType,
        params.workspaceId
      );
      return result(await api.replay(params.eventId, params.attemptId));
    }
  );
}
