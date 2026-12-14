import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { type ClientSource, resolveClient } from "../tool-client.ts";

const workspaceId = z.string().min(1).optional();
const id = z.string().min(1).describe("Article ID from list_articles");
const publicationId = z
  .string()
  .min(1)
  .describe("Publication ID from get_article");
const expectedVersion = z
  .number()
  .int()
  .positive()
  .describe("Exact draftVersion from get_article");
const idempotencyKey = z
  .string()
  .min(1)
  .max(100)
  .describe(
    "Unique per operation. Reuse for an identical request after an interruption."
  );
const content = z
  .object({
    title: z.string().min(1),
    summary: z.string().optional(),
    document: z
      .object({
        version: z.literal(1),
        blocks: z
          .array(z.record(z.string(), z.unknown()))
          .describe(
            'Structured blocks, e.g. [{"type":"paragraph","children":[{"type":"text","text":"Hello"}]}]'
          ),
      })
      .strict(),
  })
  .strict();
const result = (value: unknown) => ({
  content: [{ type: "text" as const, text: JSON.stringify(value) }],
});

export function registerArticleTools(server: McpServer, client: ClientSource) {
  const read = (extra: { signal: AbortSignal }, workspace?: string) =>
    resolveClient(client, extra, "posts:read").articles(workspace);
  const write = (extra: { signal: AbortSignal }, workspace?: string) =>
    resolveClient(client, extra, "posts:write").articles(workspace);
  server.tool(
    "list_cms_connections",
    "List connected CMS sites, selected destinations and publication permissions.",
    { workspaceId },
    async (params, extra) => {
      const api = await resolveClient(client, extra, "accounts:read").articles(
        params.workspaceId
      );
      return result(await api.sites());
    }
  );
  const connectionId = z
    .string()
    .min(1)
    .describe("Connection ID from list_cms_connections");
  const setup = (extra: { signal: AbortSignal }, workspace?: string) =>
    resolveClient(client, extra, "accounts:write").articles(workspace);
  server.registerTool(
    "list_cms_destination_choices",
    {
      description:
        "List Shopify blogs, Wix members or Webflow collections. Pass a Webflow collectionId to inspect fields. For Wix set wixTerms to categories or tags and pass the returned nextOffset as offset for another page. Requires accounts:write.",
      inputSchema: z.strictObject({
        workspaceId,
        connectionId,
        collectionId: z.string().min(1).optional(),
        wixTerms: z.enum(["categories", "tags"]).optional(),
        offset: z.number().int().nonnegative().optional(),
      }),
    },
    async (params, extra) => {
      const api = await setup(extra, params.workspaceId);
      return result(
        await api.destinationChoices(
          params.connectionId,
          params.collectionId,
          params
        )
      );
    }
  );
  server.registerTool(
    "configure_cms_destination",
    {
      description:
        "Save a destination from list_cms_destination_choices with explicit user authorization. This changes the connection for future articles. Requires accounts:write.",
      inputSchema: z.strictObject({
        workspaceId,
        connectionId,
        destination: z.discriminatedUnion("provider", [
          z.strictObject({
            provider: z.literal("shopify"),
            blogId: z.string(),
            authorName: z.string(),
          }),
          z.strictObject({ provider: z.literal("wix"), memberId: z.string() }),
          z.strictObject({
            provider: z.literal("webflow"),
            collectionId: z.string(),
            bodyField: z.string(),
            summaryField: z.string().optional(),
            imageField: z.string().optional(),
          }),
        ]),
      }),
    },
    async (params, extra) => {
      const api = await setup(extra, params.workspaceId);
      return result(
        await api.configureDestination(params.connectionId, params.destination)
      );
    }
  );
  server.tool(
    "list_articles",
    "List up to 100 CMS drafts and publication receipts. Continue with nextCursor until null.",
    { workspaceId, cursor: z.string().min(1).max(200).optional() },
    async (params, extra) => {
      const api = await read(extra, params.workspaceId);
      return result(await api.list(params.cursor));
    }
  );
  server.tool(
    "get_article",
    "Read a CMS draft, its version and publication receipts.",
    { workspaceId, id },
    async (params, extra) => {
      const api = await read(extra, params.workspaceId);
      return result(await api.get(params.id));
    }
  );
  server.tool(
    "create_article",
    "Create a local article draft without sending it to a site.",
    { workspaceId, content, idempotencyKey },
    async ({ workspaceId: workspace, ...body }, extra) => {
      const api = await write(extra, workspace);
      return result(await api.create(body));
    }
  );
  server.tool(
    "save_article",
    "Save a new local revision. On conflict, read the latest draft before editing.",
    { workspaceId, id, expectedVersion, content },
    async ({ workspaceId: workspace, id: articleId, ...body }, extra) => {
      const api = await write(extra, workspace);
      return result(await api.save(articleId, body));
    }
  );
  server.registerTool(
    "publish_article",
    {
      description:
        "Queue a saved revision at a CMS site only with explicit user authorization. Omit scheduledAt for immediate delivery. Check get_article for the final outcome.",
      inputSchema: z
        .object({
          workspaceId,
          id,
          expectedVersion,
          idempotencyKey,
          connectionId: z
            .string()
            .min(1)
            .describe("Ready destination from list_cms_connections"),
          operation: z.enum(["create", "update"]),
          options: z
            .record(z.string(), z.unknown())
            .describe(
              "WordPress takes status draft, private or publish. For shopify, wix or webflow include provider and status draft or published. Wix accepts categoryIds and tagIds as arrays of existing site GUIDs."
            ),
          scheduledAt: z.string().datetime({ offset: true }).optional(),
        })
        .strict(),
    },
    async ({ workspaceId: workspace, id: articleId, ...body }, extra) => {
      const api = await write(extra, workspace);
      return result(await api.publish(articleId, body));
    }
  );
  for (const action of ["cancel", "retry"] as const) {
    server.tool(
      action + "_article_publication",
      action === "cancel"
        ? "Cancel a queued delivery. Published posts stay online."
        : "Retry a confirmed failure for the exact saved revision with user approval. Reconcile unknown outcomes first.",
      { workspaceId, id, publicationId },
      async (params, extra) => {
        const api = await write(extra, params.workspaceId);
        return result(await api[action](params.id, params.publicationId));
      }
    );
  }
  server.tool(
    "reconcile_article_publication",
    "Verify an existing remote post against an uncertain publication without resending.",
    { workspaceId, id, publicationId, remoteId: z.string().min(1).max(200) },
    async (params, extra) => {
      const api = await write(extra, params.workspaceId);
      return result(
        await api.reconcile(params.id, params.publicationId, params.remoteId)
      );
    }
  );
}
