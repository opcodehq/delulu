import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { DeluluApiClient } from "../api-client.ts";
import { type ClientSource, resolveClient } from "../tool-client.ts";

const workspaceId = z.string().min(1).optional().describe("Workspace ID");
const mediaIdPattern = /^media_[A-Za-z0-9_-]{12}$/;
const metadata = (item: Awaited<ReturnType<DeluluApiClient["getMedia"]>>) => ({
  id: item.id,
  status: item.status,
  mediaType: item.mediaType,
  mimeType: item.mimeType,
  sizeBytes: item.sizeBytes,
  width: item.width,
  height: item.height,
  durationSeconds: item.durationSeconds,
  altText: item.altText,
  createdAt: item.createdAt,
});
const result = (value: unknown) => ({
  content: [{ type: "text" as const, text: JSON.stringify(value) }],
});

export function registerMediaTools(server: McpServer, client: ClientSource) {
  server.tool(
    "list_media",
    "List workspace media newest first. Pass nextOffset as offset for another page. Attach only ready items.",
    {
      workspaceId,
      limit: z.number().int().min(1).max(100).default(20),
      offset: z
        .number()
        .int()
        .min(0)
        .max(Number.MAX_SAFE_INTEGER - 100)
        .default(0),
    },
    async (params, extra) => {
      const page = await resolveClient(client, extra, "posts:read").listMedia(
        params
      );
      const next = page.offset + page.data.length;
      return result({
        ...page,
        data: page.data.map(metadata),
        nextOffset: page.data.length && next < page.total ? next : null,
      });
    }
  );
  server.tool(
    "get_media",
    "Check a workspace media ID before attaching it to a post. Only ready items are usable.",
    {
      workspaceId,
      mediaId: z.string().regex(mediaIdPattern),
    },
    async (params, extra) => {
      const item = await resolveClient(client, extra, "posts:read").getMedia(
        params.mediaId,
        params.workspaceId
      );
      return result(metadata(item));
    }
  );
  server.tool(
    "import_media",
    "Import an image or video from a public HTTPS or public Google Drive URL",
    {
      workspaceId,
      url: z.string().url(),
      filename: z.string().optional(),
      altText: z.string().optional(),
      idempotencyKey: z.string().optional(),
    },
    async (params, extra) => {
      const result = await resolveClient(
        client,
        extra,
        "media:write"
      ).importMedia(params);
      return {
        content: [
          { type: "text" as const, text: JSON.stringify(result, null, 2) },
        ],
      };
    }
  );
}
