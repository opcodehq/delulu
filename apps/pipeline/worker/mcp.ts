import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { z } from "zod";
import {
  type Actor,
  contentCreate,
  contentQueryShape,
  contentUpdate,
  contentUpdateShape,
  docCreate,
  docUpdate,
  formats,
  platforms,
  stages,
} from "../shared/content.ts";
import { listActivity } from "./activity.ts";
import {
  createContent,
  getContent,
  listContent,
  readBoard,
  updateContent,
} from "./content-store.ts";
import { createDoc, getDoc, listDocs, updateDoc } from "./doc-store.ts";
import { PipelineError } from "./errors.ts";
import type { Space } from "./space.ts";

const instructions = `Pipeline is a workspace's record of every piece of content it makes. Keep it current as you work.

- Add content as soon as it exists, even as a one-line idea. Check with list_content first to avoid duplicates.
- Stages: idea (not written), scripting (being written), created (finished and ready, not posted), scheduled, posted.
- script is the full script or draft in Markdown. caption is the exact text that goes out with the post. positioning is the angle: who it is for, the hook and why it works.
- Read the "Positioning" docs with list_docs and get_doc before writing something new.
- To change a title, positioning, script or caption, read the content first and pass its version as expectedVersion. On a conflict, read it again and merge, because someone may have edited it.
- You cannot publish from here. People post from the app.`;

const id = z.string().min(1).max(100);
const readOnly = { readOnlyHint: true, openWorldHint: false } as const;
const writes = {
  readOnlyHint: false,
  destructiveHint: false,
  openWorldHint: false,
} as const;

/** Turns expected failures into messages the agent can act on. */
const reply = async (work: () => Promise<unknown>) => {
  try {
    const text = JSON.stringify(await work(), null, 2);
    return { content: [{ type: "text" as const, text }] };
  } catch (error) {
    const known =
      error instanceof PipelineError
        ? error.message
        : error instanceof z.ZodError
          ? error.issues
              .map((issue) =>
                [issue.path.join("."), issue.message].filter(Boolean).join(": ")
              )
              .join("; ")
          : null;
    if (!known) {
      console.error("MCP tool failed", error);
    }
    return {
      content: [
        {
          type: "text" as const,
          text: known ?? "Something went wrong. Try again.",
        },
      ],
      isError: true,
    };
  }
};

const createServer = (space: Space, agent: Actor, origin: string) => {
  const server = new McpServer(
    { name: "Delulu Pipeline", version: "1.0.0" },
    { instructions }
  );
  const withUrl = <T extends { id: string }>(content: T) => ({
    ...content,
    url: `${origin}/content/${content.id}?workspace=${encodeURIComponent(space.workspaceId)}`,
  });

  server.registerTool(
    "get_overview",
    {
      title: "Get overview",
      description:
        "Counts for each stage, how much was created in the last 24 hours and 7 days, and recent activity.",
      inputSchema: {},
      annotations: readOnly,
    },
    () =>
      reply(async () => {
        const now = Date.now();
        const day = 24 * 60 * 60 * 1000;
        const [board, activity] = await Promise.all([
          readBoard(space, { today: now - day, week: now - 7 * day }),
          listActivity(space, { limit: 15 }),
        ]);
        return {
          stages: Object.fromEntries(
            stages.map((stage) => [stage, board.columns[stage].total])
          ),
          createdLast24Hours: board.createdToday,
          createdLast7Days: board.createdThisWeek,
          recentActivity: activity.data,
        };
      })
  );

  server.registerTool(
    "list_content",
    {
      title: "List content",
      description:
        "List content, newest first. Returns summaries without scripts. Use get_content for the full text.",
      inputSchema: {
        ...contentQueryShape,
        createdSince: z
          .string()
          .datetime({ offset: true })
          .optional()
          .describe("Only content created at or after this ISO 8601 time"),
        archived: z.boolean().optional(),
        limit: z.number().int().min(1).max(100).optional(),
        cursor: z.string().max(200).optional(),
      },
      annotations: readOnly,
    },
    ({ createdSince, limit, ...query }) =>
      reply(() =>
        listContent(space, {
          ...query,
          limit: limit ?? 30,
          createdSince: createdSince ? Date.parse(createdSince) : undefined,
        })
      )
  );

  server.registerTool(
    "get_content",
    {
      title: "Get content",
      description:
        "Read one piece of content in full, including its script, caption and current version.",
      inputSchema: { id },
      annotations: readOnly,
    },
    (input) => reply(async () => withUrl(await getContent(space, input.id)))
  );

  server.registerTool(
    "add_content",
    {
      title: "Add content",
      description: `Track a new piece of content. Formats: ${formats.join(", ")}. Platforms: ${platforms.join(", ")}. Set externalKey to your own stable ID so repeating this call returns the original instead of a duplicate.`,
      inputSchema: contentCreate.shape,
      annotations: { ...writes, idempotentHint: false },
    },
    (input) =>
      reply(async () => {
        const { content, created } = await createContent(
          space,
          agent,
          contentCreate.parse(input)
        );
        return { created, ...withUrl(content) };
      })
  );

  server.registerTool(
    "update_content",
    {
      title: "Update content",
      description:
        "Change any field, move content to another stage, or archive it. Only the fields you pass change. Changing the title, positioning, script or caption needs expectedVersion from get_content.",
      inputSchema: { id, ...contentUpdateShape },
      annotations: writes,
    },
    ({ id: contentId, ...input }) =>
      reply(async () =>
        withUrl(
          await updateContent(
            space,
            agent,
            contentId,
            contentUpdate.parse(input)
          )
        )
      )
  );

  server.registerTool(
    "list_docs",
    {
      title: "List docs",
      description:
        "List reference docs such as positioning, brand voice and hook ideas.",
      inputSchema: { search: z.string().max(200).optional() },
      annotations: readOnly,
    },
    ({ search }) => reply(() => listDocs(space, search))
  );

  server.registerTool(
    "get_doc",
    {
      title: "Get doc",
      description: "Read one reference doc in Markdown.",
      inputSchema: { id },
      annotations: readOnly,
    },
    (input) => reply(() => getDoc(space, input.id))
  );

  server.registerTool(
    "save_doc",
    {
      title: "Save doc",
      description:
        "Create a doc by omitting id, or update one by passing its id and expectedVersion from get_doc.",
      inputSchema: {
        id: id.optional(),
        title: z.string().max(300).optional(),
        body: z.string().max(200_000).optional(),
        expectedVersion: z.number().int().positive().optional(),
      },
      annotations: writes,
    },
    ({ id: docId, ...input }) =>
      reply(() =>
        docId
          ? updateDoc(space, agent, docId, docUpdate.parse(input))
          : createDoc(
              space,
              agent,
              docCreate.parse({ title: input.title, body: input.body })
            )
      )
  );

  return server;
};

/** Stateless: every request stands alone, so a restart never strands an agent. */
export const handleMcp = async (
  request: Request,
  space: Space,
  agent: Actor
): Promise<Response> => {
  if (request.method !== "POST") {
    return new Response(null, { status: 405, headers: { allow: "POST" } });
  }
  const server = createServer(space, agent, new URL(request.url).origin);
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  await server.connect(transport);
  return transport.handleRequest(request);
};
