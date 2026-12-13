// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";
import { resource as audience } from "../app/mcp/config";
import { POST } from "../app/mcp/route";

const call = async (
  token: string,
  workspaceId?: string,
  signal?: AbortSignal,
  tool = {
    name: "list_accounts",
    arguments: {} as Record<string, unknown>,
  }
) => {
  const response = await POST(
    new Request("https://app.test/mcp", {
      method: "POST",
      signal,
      headers: {
        accept: "application/json, text/event-stream",
        "content-type": "application/json",
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: tool.name,
          arguments: { workspaceId, ...tool.arguments },
        },
      }),
    })
  );
  return { status: response.status, body: await response.text() };
};
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});
it("isolates concurrent tokens, enforces grants and checks revocation on reconnect", async () => {
  vi.stubEnv("DELULU_WORKSPACE_ID", "workspace_host");
  let active = true;
  const calls: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = new Request(input, init);
      const url = new URL(req.url);
      if (url.pathname === "/oauth/introspect") {
        const token = new URLSearchParams(await req.text()).get("token");
        return Response.json({
          active,
          sub: "user",
          aud: token === "wrong" ? "https://wrong.test" : audience,
          scopes: token === "denied" ? [] : ["accounts:read"],
          workspaceId: `workspace_${token}`,
        });
      }
      calls.push(`${req.headers.get("authorization")} ${url.pathname}`);
      return Response.json({ data: [], total: 0, limit: 50, offset: 0 });
    })
  );
  const results = await Promise.all([call("one"), call("two")]);
  for (const result of results) {
    expect(result.status).toBe(200);
    expect(result.body).not.toContain('"isError":true');
  }
  expect(calls.sort()).toEqual([
    "Bearer one /v1/workspaces/workspace_one/connections",
    "Bearer two /v1/workspaces/workspace_two/connections",
  ]);
  expect((await call("one", "workspace_two")).body).toContain('"isError":true');
  expect((await call("denied")).body).toContain('"isError":true');
  expect((await call("wrong")).status).toBe(401);
  active = false;
  expect((await call("one")).status).toBe(401);
  expect(calls).toHaveLength(2);
});

it("cancels an in-flight provider request when its caller disconnects", async () => {
  const controller = new AbortController();
  let downstream: AbortSignal | undefined;
  vi.stubGlobal(
    "fetch",
    vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const req = new Request(input, init);
      if (new URL(req.url).pathname === "/oauth/introspect") {
        return Promise.resolve(
          Response.json({
            active: true,
            sub: "user",
            aud: audience,
            scopes: ["accounts:read"],
            workspaceId: "workspace_bound",
          })
        );
      }
      downstream = req.signal;
      return new Promise<Response>((resolve, reject) => {
        const timer = setTimeout(
          () =>
            resolve(Response.json({ data: [], limit: 1, total: 0, offset: 0 })),
          350
        );
        req.signal.addEventListener(
          "abort",
          () => {
            clearTimeout(timer);
            reject(req.signal.reason);
          },
          { once: true }
        );
        controller.abort();
      });
    })
  );
  await call("token", "workspace_bound", controller.signal);
  expect(downstream?.aborted).toBe(true);
});

it.each([
  {
    tool: {
      name: "list_youtube_categories",
      arguments: { id: "connection_channel", regionCode: "US" },
    },
    expected: "youtube-categories?regionCode=US",
    payload: [{ id: "27", title: "Education" }],
  },
  {
    tool: {
      name: "list_pinterest_destinations",
      arguments: { id: "connection_channel", boardId: "123" },
    },
    expected: "pinterest-destinations?boardId=123",
    payload: { items: [{ id: "27", name: "Education" }], bookmark: null },
  },
] as const)("requires accounts:read and the bound workspace for $tool.name", async ({
  tool,
  expected,
  payload,
}) => {
  const downstream: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      const url = new URL(request.url);
      if (url.pathname === "/oauth/introspect") {
        const token = new URLSearchParams(await request.text()).get("token");
        return Response.json({
          active: true,
          sub: "user",
          aud: audience,
          workspaceId: "workspace_bound",
          scopes: token === "read" ? ["accounts:read"] : ["posts:write"],
        });
      }
      downstream.push(
        request.headers.get("authorization") + " " + url.pathname + url.search
      );
      return Response.json(payload);
    })
  );
  expect((await call("write", undefined, undefined, tool)).body).toContain(
    "isError"
  );
  expect(
    (await call("read", "workspace_other", undefined, tool)).body
  ).toContain("isError");
  expect(downstream).toEqual([]);
  expect((await call("read", undefined, undefined, tool)).body).toContain(
    "Education"
  );
  expect(downstream).toEqual([
    "Bearer read /v1/workspaces/workspace_bound/connections/connection_channel/" +
      expected,
  ]);
});

it("lets hosted article readers page their workspace without granting publication recovery", async () => {
  const calls: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      const url = new URL(request.url);
      if (url.pathname === "/oauth/introspect") {
        return Response.json({
          active: true,
          sub: "user",
          aud: audience,
          workspaceId: "workspace_bound",
          scopes: ["posts:read"],
        });
      }
      calls.push(request.method + " " + url.pathname + url.search);
      return Response.json({ data: [], nextCursor: null });
    })
  );
  const list = {
    name: "list_articles",
    arguments: { cursor: "articles:workspace_bound:123:abc" },
  };
  const page = await call("reader", undefined, undefined, list);
  expect(page.status).toBe(200);
  expect(page.body).toContain("nextCursor");
  expect(
    (await call("reader", "workspace_other", undefined, list)).body
  ).toContain('"isError":true');
  for (const name of [
    "cancel_article_publication",
    "retry_article_publication",
    "reconcile_article_publication",
  ]) {
    const response = await call("reader", undefined, undefined, {
      name,
      arguments: { id: "article", publicationId: "pub", remoteId: "123" },
    });
    expect(response.body).toContain("Missing required scope: posts:write");
  }
  expect(calls).toEqual([
    "GET /v1/workspaces/workspace_bound/articles?cursor=articles%3Aworkspace_bound%3A123%3Aabc",
  ]);
});

it("isolates channel reads and stops a revoked publishing grant before any further sends", async () => {
  const calls: { path: string; body: string }[] = [];
  let active = true;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = new Request(input, init);
      const url = new URL(req.url);
      if (url.pathname === "/oauth/introspect") {
        const token = new URLSearchParams(await req.text()).get("token");
        return Response.json({
          active,
          sub: "user",
          aud: audience,
          workspaceId: "workspace_bound",
          scopes: token === "editor" ? ["posts:write"] : ["accounts:read"],
        });
      }
      calls.push({ path: url.pathname, body: await req.text() });
      return Response.json(
        url.pathname.endsWith("/channel-connections")
          ? {
              available: true,
              unavailableReason: null,
              connections: [],
              destinations: [],
            }
          : { data: [] }
      );
    })
  );
  const sites = { name: "list_channel_destinations", arguments: {} };
  const payload = {
    destinationIds: ["dest"],
    options: { silent: true },
    expectedVersion: 1,
    idempotencyKey: "launch",
    scheduledAt: "2030-01-01T12:00:00Z",
  };
  const send = {
    name: "send_channel_message",
    arguments: { id: "draft", ...payload },
  };
  expect((await call("reader", undefined, undefined, sites)).body).toContain(
    "destinations"
  );
  expect((await call("reader", undefined, undefined, send)).body).toContain(
    "Missing required scope: posts:write"
  );
  expect(
    (await call("editor", "workspace_other", undefined, send)).body
  ).toContain('"isError":true');
  expect((await call("editor", undefined, undefined, send)).body).not.toContain(
    '"isError":true'
  );
  active = false;
  expect((await call("editor", undefined, undefined, send)).status).toBe(401);
  expect(calls.map((row) => row.path)).toEqual([
    "/v1/workspaces/workspace_bound/channel-connections",
    "/v1/workspaces/workspace_bound/channel-messages/draft/deliveries",
  ]);
  expect(JSON.parse(calls[1]!.body)).toEqual(payload);
});
