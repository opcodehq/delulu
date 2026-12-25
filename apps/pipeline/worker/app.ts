import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import {
  type Actor,
  boardQuery,
  contentCreate,
  contentListQuery,
  contentUpdate,
  docCreate,
  docUpdate,
  tokenCreate,
} from "../shared/content.ts";
import { sendRequest } from "../shared/delulu.ts";
import {
  type Session,
  type SessionWorkspace,
  WORKSPACE_HEADER,
} from "../shared/session.ts";
import { listActivity } from "./activity.ts";
import {
  authenticateAgent,
  createToken,
  listTokens,
  revokeToken,
} from "./agent-tokens.ts";
import {
  createContent,
  getContent,
  listContent,
  readBoard,
  updateContent,
} from "./content-store.ts";
import {
  dismissDelivery,
  listAccounts,
  listDeliveries,
  listMedia,
  refreshDelivery,
  sendToDelulu,
  syncDeliveries,
} from "./delulu.ts";
import { createDoc, getDoc, listDocs, updateDoc } from "./doc-store.ts";
import { type Env, isOpenTo } from "./env.ts";
import { forbidden, PipelineError } from "./errors.ts";
import { authenticateMember, type Member, readBearer } from "./identity.ts";
import { handleMcp } from "./mcp.ts";
import type { Space } from "./space.ts";

const MAX_BODY = 2 * 1024 * 1024;

interface App {
  Bindings: Env;
  Variables: {
    member: Member;
    workspace: SessionWorkspace;
    space: Space;
    actor: Actor;
  };
}

const json = async <T extends z.ZodTypeAny>(
  request: { json(): Promise<unknown> },
  schema: T
): Promise<z.output<T>> => {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    throw new PipelineError(400, "bad_json", "Expected a JSON body");
  }
  return schema.parse(body);
};

export const app = new Hono<App>();

app.onError((error, c) => {
  if (error instanceof PipelineError) {
    return c.json(
      { error: { code: error.code, message: error.message } },
      error.status
    );
  }
  if (error instanceof z.ZodError) {
    const [issue] = error.issues;
    const path = issue?.path.join(".");
    return c.json(
      {
        error: {
          code: "invalid",
          message: [path, issue?.message ?? "Invalid request"]
            .filter(Boolean)
            .join(": "),
        },
      },
      422
    );
  }
  console.error("Request failed", c.req.method, c.req.path, error);
  return c.json(
    { error: { code: "internal", message: "Something went wrong" } },
    500
  );
});

app.use(async (c, next) => {
  await next();
  c.header("cache-control", "no-store");
});
app.use(
  bodyLimit({
    maxSize: MAX_BODY,
    onError: (c) =>
      c.json(
        { error: { code: "too_large", message: "That is too long to save" } },
        413
      ),
  })
);

app.all("/mcp", async (c) => {
  const agent = await authenticateAgent(
    c.env.DB,
    readBearer(c.req.header("authorization"))
  );
  if (!(agent && isOpenTo(c.env, agent.workspaceId))) {
    return c.json(
      { error: { code: "unauthorized", message: "Use a valid agent token" } },
      401,
      { "www-authenticate": "Bearer" }
    );
  }
  return handleMcp(
    c.req.raw,
    { db: c.env.DB, workspaceId: agent.workspaceId },
    { name: agent.name, userId: null }
  );
});

// People sign in with Delulu. Agents use /mcp.
app.use("/api/*", async (c, next) => {
  c.set(
    "member",
    await authenticateMember(c.env, readBearer(c.req.header("authorization")))
  );
  await next();
});

app.get("/api/session", (c) => {
  const { user, workspaces } = c.get("member");
  return c.json({ user, workspaces } satisfies Session);
});

// Everything below is one workspace's.
app.use("/api/*", async (c, next) => {
  const { user, workspaces } = c.get("member");
  const id = c.req.header(WORKSPACE_HEADER);
  const workspace = workspaces.find((item) => item.id === id && item.open);
  if (!workspace) {
    throw forbidden("You cannot open this workspace in Pipeline");
  }
  c.set("workspace", workspace);
  c.set("space", { db: c.env.DB, workspaceId: workspace.id });
  c.set("actor", { name: user.name, userId: user.id });
  await next();
});

app.get("/api/board", async (c) =>
  c.json(await readBoard(c.get("space"), boardQuery.parse(c.req.query())))
);
app.get("/api/content", async (c) => {
  const { archived, ...query } = contentListQuery.parse(c.req.query());
  return c.json(
    await listContent(c.get("space"), {
      ...query,
      archived: archived === "true",
    })
  );
});
app.post("/api/content", async (c) => {
  const { content } = await createContent(
    c.get("space"),
    c.get("actor"),
    await json(c.req, contentCreate)
  );
  return c.json(content, 201);
});
app.get("/api/content/:id", async (c) =>
  c.json(await getContent(c.get("space"), c.req.param("id")))
);
app.patch("/api/content/:id", async (c) =>
  c.json(
    await updateContent(
      c.get("space"),
      c.get("actor"),
      c.req.param("id"),
      await json(c.req, contentUpdate)
    )
  )
);

app.get("/api/docs", async (c) =>
  c.json(await listDocs(c.get("space"), c.req.query("search")))
);
app.post("/api/docs", async (c) =>
  c.json(
    await createDoc(
      c.get("space"),
      c.get("actor"),
      await json(c.req, docCreate)
    ),
    201
  )
);
app.get("/api/docs/:id", async (c) =>
  c.json(await getDoc(c.get("space"), c.req.param("id")))
);
app.patch("/api/docs/:id", async (c) =>
  c.json(
    await updateDoc(
      c.get("space"),
      c.get("actor"),
      c.req.param("id"),
      await json(c.req, docUpdate)
    )
  )
);

app.get("/api/activity", async (c) => {
  const query = z
    .object({
      cursor: z.coerce.number().int().positive().optional(),
      subjectId: z.string().max(100).optional(),
    })
    .parse(c.req.query());
  return c.json(await listActivity(c.get("space"), query));
});

app.use("/api/tokens/*", async (c, next) => {
  if (!c.get("workspace").managesAgents) {
    throw forbidden("Only owners and admins can manage agents");
  }
  await next();
});
app.get("/api/tokens", async (c) => c.json(await listTokens(c.get("space"))));
app.post("/api/tokens", async (c) => {
  const { name } = await json(c.req, tokenCreate);
  return c.json(await createToken(c.get("space"), name), 201);
});
app.delete("/api/tokens/:id", async (c) => {
  await revokeToken(c.get("space"), c.req.param("id"));
  return c.body(null, 204);
});

app.get("/api/delulu/accounts", async (c) =>
  c.json(await listAccounts(c.env, c.get("member"), c.get("space")))
);
app.get("/api/delulu/media", async (c) => {
  const { offset } = z
    .object({ offset: z.coerce.number().int().nonnegative().default(0) })
    .parse(c.req.query());
  return c.json(
    await listMedia(c.env, c.get("member"), c.get("space"), offset)
  );
});

app.get("/api/content/:id/deliveries", async (c) =>
  c.json(await listDeliveries(c.env, c.get("space"), c.req.param("id")))
);
app.post("/api/content/:id/deliveries", async (c) => {
  const input = await json(c.req, sendRequest);
  const content = await getContent(c.get("space"), c.req.param("id"));
  return c.json(
    await sendToDelulu(c.env, c.get("member"), c.get("space"), content, input),
    201
  );
});
app.post("/api/deliveries/sync", async (c) =>
  c.json(await syncDeliveries(c.env, c.get("member"), c.get("space")))
);
app.post("/api/deliveries/:id/refresh", async (c) =>
  c.json(
    await refreshDelivery(
      c.env,
      c.get("member"),
      c.get("space"),
      c.req.param("id")
    )
  )
);
app.delete("/api/deliveries/:id", async (c) => {
  await dismissDelivery(
    c.get("space"),
    c.req.param("id"),
    c.req.query("acceptDuplicate") === "true"
  );
  return c.body(null, 204);
});

app.all("/api/*", () => {
  throw new PipelineError(404, "not_found", "No such endpoint");
});
