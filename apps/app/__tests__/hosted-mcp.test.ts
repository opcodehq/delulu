// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";
import { resource as audience } from "../app/mcp/config";
import { DELETE, GET, POST } from "../app/mcp/route";
import { analyticsFixture } from "../testing/browser/analytics-fixtures";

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

it("rejects stale session IDs before tool dispatch and accepts fresh initialization", async () => {
  const calls: string[] = [];
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      const path = new URL(request.url).pathname;
      if (path === "/oauth/introspect") {
        return Response.json({
          active: true,
          sub: "user",
          aud: audience,
          workspaceId: "workspace_bound",
          scopes: ["accounts:read"],
        });
      }
      calls.push(path);
      return Response.json({ data: [], total: 0, limit: 50, offset: 0 });
    }
  );
  const url = "https://app.test/mcp";
  const headers = {
    accept: "application/json, text/event-stream",
    "content-type": "application/json",
    authorization: "Bearer current",
  };
  const stale = { ...headers, "Mcp-Session-Id": "expired-session" };
  const body = JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: { name: "list_accounts", arguments: {} },
  });
  const result = await POST(
    new Request(url, { method: "POST", headers: stale, body })
  );
  expect(result.status).toBe(404);
  expect(await result.text()).not.toContain("expired-session");
  expect((await GET(new Request(url, { headers: stale }))).status).toBe(404);
  expect(
    (await DELETE(new Request(url, { method: "DELETE", headers: stale })))
      .status
  ).toBe(404);
  expect(
    (
      await POST(
        new Request(url, {
          method: "POST",
          headers: { ...stale, authorization: "" },
          body,
        })
      )
    ).status
  ).toBe(401);
  expect(calls).toEqual([]);

  const fresh = await POST(
    new Request(url, {
      method: "POST",
      headers,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "initialize",
        params: {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "test", version: "1.0" },
        },
      }),
    })
  );
  expect(fresh.status).toBe(200);
  expect(fresh.headers.has("Mcp-Session-Id")).toBe(false);
  expect(await fresh.text()).toContain("serverInfo");
  expect((await call("current")).body).not.toContain('"isError":true');
  expect(calls).toEqual(["/v1/workspaces/workspace_bound/connections"]);
});

it("withholds analytics from another workspace before returning hosted tool content", async () => {
  const connectionId = "connection_facebook";
  const report = analyticsFixture(connectionId, "2026-10-03T00:00:00Z", 30);
  let workspaceId = "workspace_other";
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = new Request(input, init);
      const url = new URL(req.url);
      if (url.pathname === "/oauth/introspect") {
        return Response.json({
          active: true,
          sub: "user",
          aud: audience,
          scopes: ["stats:read"],
          workspaceId: "workspace_a",
        });
      }
      expect(req.headers.get("authorization")).toBe("Bearer user");
      expect(url.pathname).toBe(
        "/v1/workspaces/workspace_a/analytics/connections/connection_facebook/insights"
      );
      expect(url.searchParams.get("windowDays")).toBe("30");
      return Response.json({
        ...report,
        reporting: { ...report.reporting, workspaceId },
      });
    })
  );
  const read = () =>
    call("user", undefined, undefined, {
      name: "get_insights",
      arguments: { connectionId },
    });
  const rejected = await read();
  expect(rejected.body).toContain('"isError":true');
  expect(rejected.body).not.toContain("Bakery launch");
  workspaceId = "workspace_a";
  expect((await read()).body).toContain("Bakery launch");
});

it("checks both grants before delivery reporting and withholds unrelated rankings", async () => {
  const workspaceId = "workspace_a";
  const connectionId = "connection_facebook";
  const selection = {
    postId: "post_a",
    revisionId: "revision_a",
    targetId: "target_a",
  };
  const when = "2026-10-03T00:00:00Z";
  const report = analyticsFixture(connectionId, when, 7);
  const requests: string[] = [];
  let scopes = ["posts:read"];
  let reportWorkspace = "other";
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = new Request(input, init);
      const url = new URL(req.url);
      if (url.pathname === "/oauth/introspect") {
        return Response.json({
          active: true,
          sub: "user",
          aud: audience,
          scopes,
          workspaceId,
        });
      }
      requests.push(url.pathname);
      expect(req.headers.get("authorization")).toBe("Bearer user");
      if (url.pathname === "/v1/workspaces/workspace_a/posts/post_a") {
        return Response.json({
          id: selection.postId,
          workspaceId,
          status: "published",
          source: "api",
          externalSubmissionId: null,
          createdAt: when,
          updatedAt: when,
          groups: [],
          selectedRevisionId: selection.revisionId,
          targets: [
            {
              id: selection.targetId,
              revisionId: selection.revisionId,
              groupId: "a",
              connectionId,
              settings: { platform: "FACEBOOK", values: { privacy: "PUBLIC" } },
              scheduledAt: null,
              status: "published",
              platformPostId: "103_456",
              platformPostUrl: null,
              postedAt: when,
              error: null,
              attempts: 1,
            },
          ],
        });
      }
      expect(url.pathname).toBe(
        "/v1/workspaces/workspace_a/analytics/connections/connection_facebook/insights"
      );
      expect(url.searchParams.get("windowDays")).toBe("7");
      const metric = report.topPosts[0]!;
      return Response.json({
        ...report,
        reporting: { ...report.reporting, workspaceId: reportWorkspace },
        topPosts: [
          {
            ...metric,
            receipt: { postId: selection.postId, targetId: selection.targetId },
          },
          { ...metric, id: "other", caption: "Private ranking" },
        ],
      });
    }
  );
  const read = (includeMetrics: boolean, workspace?: string) =>
    call("user", workspace, undefined, {
      name: "get_delivery",
      arguments: { ...selection, includeMetrics },
    });
  expect((await read(true)).body).toContain('"isError":true');
  scopes = ["stats:read"];
  expect((await read(true)).body).toContain('"isError":true');
  scopes = ["posts:read"];
  expect((await read(false, "foreign")).body).toContain('"isError":true');
  expect(requests).toHaveLength(0);
  expect((await read(false)).body).toContain("103_456");
  expect(requests).toHaveLength(1);
  scopes.push("stats:read");
  const mismatch = await read(true);
  expect(mismatch.body).toContain('"isError":true');
  expect(mismatch.body).not.toContain("Bakery launch");
  reportWorkspace = workspaceId;
  const accepted = await read(true);
  expect(accepted.body).toContain("Bakery launch");
  expect(accepted.body).not.toContain("Private ranking");
  expect(requests).toHaveLength(5);
});

it("checks delivery scopes and workspace on every hosted webhook call", async () => {
  const eventType = "analytics.completed";
  const eventId = "evt_job_a";
  const attemptId = "atmpt_123";
  const base = "/v1/workspaces/workspace_a/webhooks/analytics.completed/events";
  const calls: string[] = [];
  let scopes = ["webhooks:read"];
  let active = true;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = new Request(input, init);
      const url = new URL(req.url);
      if (url.pathname === "/oauth/introspect") {
        return Response.json({
          active,
          sub: "user",
          aud: audience,
          scopes,
          workspaceId: "workspace_a",
        });
      }
      calls.push(req.method + " " + url.pathname + url.search);
      if (req.headers.get("authorization") !== "Bearer user") {
        return new Response(null, { status: 401 });
      }
      if (req.method === "GET" && url.pathname === base) {
        return Response.json({ data: [], nextCursor: "page+2" });
      }
      if (
        req.method === "GET" &&
        url.pathname === base + "/" + eventId + "/attempts"
      ) {
        return Response.json({
          data: [
            {
              id: attemptId,
              endpointId: "ep_a",
              timestamp: "2026-12-12T12:00:00Z",
              status: "failed",
              trigger: "scheduled",
              httpStatus: 502,
              durationMs: 40,
            },
          ],
          nextCursor: null,
        });
      }
      if (
        req.method === "POST" &&
        url.pathname === base + "/" + eventId + "/replay" &&
        JSON.stringify(await req.json()) === JSON.stringify({ attemptId })
      ) {
        return Response.json({ accepted: true, eventId, attemptId });
      }
      return new Response(null, { status: 404 });
    })
  );
  const run = (
    name: string,
    args: Record<string, unknown> = {},
    workspaceId?: string
  ) =>
    call("user", workspaceId, undefined, {
      name,
      arguments: { eventType, ...args },
    });
  const replay = { eventId, attemptId, confirm: true };
  expect((await run("list_webhook_events")).body).toContain("page+2");
  expect(
    (await run("list_webhook_attempts", { eventId, cursor: "page+2" })).body
  ).toContain(attemptId);
  expect((await run("replay_webhook_attempt", replay)).body).toContain(
    '"isError":true'
  );
  scopes = ["webhooks:write"];
  expect((await run("list_webhook_events")).body).toContain('"isError":true');
  expect(
    (await run("replay_webhook_attempt", replay, "workspace_b")).body
  ).toContain('"isError":true');
  expect(
    (await run("replay_webhook_attempt", { eventId, attemptId })).body
  ).toContain('"isError":true');
  expect((await run("replay_webhook_attempt", replay)).body).toContain(
    "accepted"
  );
  active = false;
  expect((await run("replay_webhook_attempt", replay)).status).toBe(401);
  expect(calls).toEqual([
    "GET " + base,
    "GET " + base + "/" + eventId + "/attempts?cursor=page%2B2",
    "POST " + base + "/" + eventId + "/replay",
  ]);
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
      name: "get_tiktok_creator",
      arguments: { id: "connection_channel" },
    },
    expected: "tiktok-creator-info",
    payload: {
      creator_username: "Education",
      privacy_level_options: ["SELF_ONLY"],
      comment_disabled: true,
      max_video_post_duration_sec: 60,
    },
  },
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

it("reads media status and pages only within the current posts grant", async () => {
  const requests: string[] = [];
  let scopes = ["media:write"];
  const id = "media_aaaaaaaaaaaa";
  const item = {
    id,
    bucketKey: "private-storage-key",
    url: "https://cdn.example.test/private",
    mediaType: "image",
    mimeType: "image/png",
    sizeBytes: "82",
    width: 1,
    height: 1,
    durationSeconds: null,
    thumbnails: [],
    altText: "Icon",
    status: "pending",
    createdAt: "2026-12-01T00:00:00.000Z",
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = new Request(input, init);
      const url = new URL(req.url);
      if (url.pathname === "/oauth/introspect") {
        return Response.json({
          active: true,
          sub: "user",
          aud: audience,
          workspaceId: "workspace_a",
          scopes,
        });
      }
      requests.push(req.method + " " + url.pathname + url.search);
      return Response.json(
        url.pathname.endsWith(id)
          ? item
          : {
              data: [{ ...item, status: "ready" }],
              limit: 1,
              offset: 1,
              total: 3,
            }
      );
    })
  );
  const get = (workspaceId?: string, mediaId = id) =>
    call("person", workspaceId, undefined, {
      name: "get_media",
      arguments: { mediaId },
    });
  const list = (offset = 1) =>
    call("person", undefined, undefined, {
      name: "list_media",
      arguments: { limit: 1, offset },
    });
  expect((await get()).body).toContain('"isError":true');
  expect((await list()).body).toContain('"isError":true');
  scopes = ["posts:read"];
  expect((await get("workspace_b")).body).toContain('"isError":true');
  expect((await get(undefined, "..")).body).toContain('"isError":true');
  expect((await list(-1)).body).toContain('"isError":true');
  expect(requests).toEqual([]);
  const record = await get();
  expect(record.body).toContain("pending");
  expect(record.body).not.toContain("private-storage-key");
  expect(record.body).not.toContain("cdn.example.test");
  const page = await list();
  expect(page.body).toContain("ready");
  expect(page.body).toContain("nextOffset");
  expect(page.body).not.toContain("private-storage-key");
  scopes = [];
  expect((await get()).body).toContain('"isError":true');
  expect(requests).toEqual([
    "GET /v1/workspaces/workspace_a/media/" + id,
    "GET /v1/workspaces/workspace_a/media?limit=1&offset=1",
  ]);
});

it("requires review access even when the caller can read and write posts", async () => {
  let scopes = ["posts:read", "posts:write"];
  const requests: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      const path = new URL(request.url).pathname;
      if (path === "/oauth/introspect") {
        return Response.json({
          active: true,
          sub: "user",
          aud: audience,
          scopes,
          workspaceId: "workspace_a",
        });
      }
      requests.push(request.method + " " + path);
      return Response.json({
        id: "review_a",
        revisionId: "revision_a",
        postId: "post_a",
        status: "pending",
        contentFingerprint: "digest",
        submittedByMemberId: "member_a",
        resolvedByMemberId: null,
        resolvedAt: null,
      });
    })
  );
  const read = (workspaceId?: string) =>
    call("user", workspaceId, undefined, {
      name: "get_post_review",
      arguments: { postId: "post_a" },
    });
  expect((await read()).body).toContain('"isError":true');
  scopes = ["reviews:read"];
  expect((await read("workspace_b")).body).toContain('"isError":true');
  expect((await read()).body).toContain("revision_a");
  scopes = [];
  expect((await read()).body).toContain('"isError":true');
  expect(requests).toEqual([
    "GET /v1/workspaces/workspace_a/reviews/posts/post_a",
  ]);
});

it("requires both scopes and previews only the selected delivery", async () => {
  const workspaceId = "workspace_a";
  const postId = "post_a";
  const revisionId = "revision_a";
  const root = "/v1/workspaces/" + workspaceId;
  const requests: string[] = [];
  let scopes: string[] = [];
  let selectedRevisionId = revisionId;
  const when = "2026-01-01T00:00:00Z";
  const group = (id: string, text: string) => ({
    id,
    isDefault: id === "a",
    segments: [{ text, media: [] }],
  });
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = new Request(input, init);
      const path = new URL(req.url).pathname;
      if (path === "/oauth/introspect") {
        return Response.json({
          active: true,
          sub: "user",
          aud: audience,
          scopes,
          workspaceId,
        });
      }
      requests.push(req.method + " " + path);
      if (path === root + "/reviews/posts/post_a") {
        return Response.json({
          id: "review_a",
          postId,
          revisionId,
          status: "pending",
          contentFingerprint: "digest",
          submittedByMemberId: "member_a",
          resolvedByMemberId: null,
          resolvedAt: null,
        });
      }
      if (path === root + "/posts/post_a") {
        return Response.json({
          id: postId,
          workspaceId,
          status: "pending_review",
          source: "api",
          externalSubmissionId: null,
          createdAt: when,
          updatedAt: when,
          selectedRevisionId,
          groups: [group("a", "Private draft")],
          selectedGroups: [
            group("b", "Unused"),
            group("a", "Selected caption"),
          ],
          targets: [
            {
              id: "t",
              groupId: "a",
              connectionId: "connection_x",
              settings: {
                platform: "TWITTER",
                values: { replyRestriction: "everyone" },
              },
              revisionId,
              scheduledAt: when,
              status: "pending",
              platformPostId: null,
              platformPostUrl: null,
              postedAt: null,
              error: null,
              attempts: 0,
            },
          ],
        });
      }
      throw new Error("Unexpected request " + path);
    }
  );
  const preview = (expectedRevisionId = revisionId, workspace?: string) =>
    call("user", workspace, undefined, {
      name: "preview_post_review",
      arguments: { postId, expectedRevisionId },
    });
  for (const scope of ["posts:read", "reviews:read"]) {
    scopes = [scope];
    expect((await preview()).body).toContain('"isError":true');
  }
  scopes = ["posts:read", "reviews:read"];
  expect((await preview(revisionId, "workspace_b")).body).toContain(
    '"isError":true'
  );
  expect(requests).toEqual([]);
  expect((await preview("stale")).body).toContain('"isError":true');
  expect(requests).toEqual(["GET " + root + "/reviews/posts/post_a"]);
  selectedRevisionId = "changed";
  expect((await preview()).body).toContain('"isError":true');
  selectedRevisionId = revisionId;
  const { body } = await preview();
  expect(body).toContain("Selected caption");
  expect(body).toContain("connection_x");
  expect(body).not.toContain("Unused");
  expect(body).not.toContain("Private draft");
  expect(requests).toEqual([
    "GET " + root + "/reviews/posts/post_a",
    ...new Array(2)
      .fill([
        "GET " + root + "/reviews/posts/post_a",
        "GET " + root + "/posts/post_a",
      ])
      .flat(),
  ]);
});

it("replays a keyed create across hosted requests with the same grant and a later-page account", async () => {
  const writes: {
    submitForReview?: boolean;
    externalSubmissionId?: string;
    groups: { id: string }[];
    targets: { connectionId: string; groupId: string }[];
  }[] = [];
  const reads: string[] = [];
  const workspaceId = "workspace_aaaaaaaaaaaa";
  const account = "connection_bbbbbbbbbbbb";
  const root = "/v1/workspaces/" + workspaceId;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = new Request(input, init);
      const url = new URL(req.url);
      if (url.pathname === "/oauth/introspect") {
        const token = new URLSearchParams(await req.text()).get("token");
        return Response.json({
          active: true,
          sub: "user",
          aud: audience,
          workspaceId,
          scopes:
            token === "read"
              ? ["accounts:read"]
              : ["accounts:read", "posts:write"],
        });
      }
      if (url.pathname === root + "/connections" && req.method === "GET") {
        reads.push(url.search);
        const offset = Number(url.searchParams.get("offset"));
        return Response.json({
          data: [
            {
              id: offset === 0 ? "connection_aaaaaaaaaaaa" : account,
              platform: "LINKEDIN",
              profileId: "profile",
              username: null,
              displayName: null,
              profileImage: null,
              expiresAt: null,
            },
          ],
          total: 2,
          offset,
          limit: 1,
        });
      }
      if (url.pathname === root + "/posts" && req.method === "POST") {
        const payload = (await req.json()) as (typeof writes)[number];
        writes.push(payload);
        if (writes.length === 1 || writes.length === 5) {
          return new Response("{", {
            headers: { "content-type": "application/json" },
          });
        }
        return Response.json({
          ...payload,
          id: "post_aaaaaaaaaaaa",
          workspaceId,
          status: payload.submitForReview ? "pending_review" : "draft",
          targets: [],
          externalSubmissionId: payload.externalSubmissionId ?? null,
          createdAt: "2031-01-01T00:00:00Z",
          updatedAt: "2031-01-01T00:00:00Z",
        });
      }
      throw new Error("Unexpected " + url.pathname);
    })
  );
  const create = (key?: string, token = "write", workspace?: string) =>
    call(token, workspace, undefined, {
      name: "create_post",
      arguments: {
        idempotencyKey: key,
        content: [{ order: 0, name: "Post", text: "Hello" }],
        socialProviderIds: [account],
      },
    });
  const key = "launch-1";
  expect((await create(key, "read")).body).toContain("isError");
  expect((await create(key, "write", "other")).body).toContain("isError");
  expect(reads).toEqual([]);
  expect((await create(key)).body).toContain("isError");
  expect(writes).toHaveLength(1);
  expect((await create(key)).body).toContain("post_aaaaaaaaaaaa");
  expect(writes).toEqual([writes[0], writes[0]]);
  expect(writes[0]).toMatchObject({
    externalSubmissionId: key,
    targets: [{ connectionId: account, groupId: writes[0]?.groups[0]?.id }],
  });
  expect((await create("   ")).body).toContain("isError");
  expect(writes).toHaveLength(2);
  await create();
  await create();
  expect(writes).toHaveLength(4);
  expect(writes[2]?.groups[0]?.id).not.toBe(writes[3]?.groups[0]?.id);
  expect(writes[2]?.externalSubmissionId).toBeUndefined();
  const page = await call("read", undefined, undefined, {
    name: "list_accounts",
    arguments: { limit: 1, offset: 1 },
  });
  expect(page.body).toContain(account);
  const submit = (token: string) =>
    call(token, workspaceId, undefined, {
      name: "submit_post_for_review",
      arguments: {
        idempotencyKey: "review-1",
        content: [{ order: 0, name: "Post", text: "Check me" }],
        socialProviderIds: [account],
        intent: "schedule",
        scheduledAt: 2_000_000_000,
      },
    });
  expect((await submit("read")).body).toContain("isError");
  expect(writes).toHaveLength(4);
  expect((await submit("write")).body).toContain("isError");
  expect((await submit("write")).body).toContain("pending_review");
  expect(writes).toHaveLength(6);
  expect(writes[4]).toEqual(writes[5]);
  expect(writes[5]).toMatchObject({
    externalSubmissionId: "review-1",
    submitForReview: true,
    intent: "schedule",
    targets: [
      { connectionId: account, scheduledAt: "2033-05-18T03:33:20.000Z" },
    ],
  });
});

it("requires a current account setup grant for CMS discovery and configuration", async () => {
  const workspaceId = "workspace_bound";
  const connectionId = "cms_site";
  const root = `/v1/workspaces/${workspaceId}/cms-connections/${connectionId}`;
  const destination = { provider: "wix", memberId: "author" };
  const choices = {
    name: "list_cms_destination_choices",
    arguments: { connectionId },
  };
  const configure = {
    name: "configure_cms_destination",
    arguments: { connectionId, destination },
  };
  const calls: unknown[] = [];
  let active = true;
  let scopes = ["accounts:read", "posts:write"];
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      const url = new URL(request.url);
      if (url.pathname === "/oauth/introspect") {
        return Response.json({
          active,
          scopes,
          sub: "user",
          aud: audience,
          workspaceId,
        });
      }
      calls.push([
        request.headers.get("authorization"),
        request.method,
        url.pathname,
        request.body ? await request.json() : null,
      ]);
      if (
        request.method === "GET" &&
        url.pathname === root + "/destination-choices"
      ) {
        return Response.json({ provider: "wix", members: [] });
      }
      if (request.method === "PUT" && url.pathname === root + "/destination") {
        return Response.json({
          id: connectionId,
          workspaceId,
          provider: "wix",
          name: "Journal",
          siteUrl: "https://journal.test",
          destination: "Ada",
          canPublish: true,
          ready: true,
          connectedAt: "2026-01-01T00:00:00Z",
        });
      }
      return new Response(null, { status: 404 });
    }
  );
  for (const tool of [choices, configure]) {
    expect((await call("user", undefined, undefined, tool)).body).toContain(
      "Missing required scope: accounts:write"
    );
  }
  scopes = ["accounts:write"];
  expect((await call("user", "other", undefined, configure)).body).toContain(
    '"isError":true'
  );
  expect((await call("user", undefined, undefined, choices)).body).toContain(
    "members"
  );
  expect((await call("user", undefined, undefined, configure)).body).toContain(
    "Ada"
  );
  active = false;
  expect((await call("user", undefined, undefined, configure)).status).toBe(
    401
  );
  expect(calls).toEqual([
    ["Bearer user", "GET", root + "/destination-choices", null],
    ["Bearer user", "PUT", root + "/destination", destination],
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
