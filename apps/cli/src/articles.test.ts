import { expect, it } from "vitest";
import { withCliApi } from "./cli-fixture.js";

it("pages and writes CMS drafts and schedules a specific revision without implicit retries", async () => {
  const content = {
    title: "Launch",
    document: {
      version: 1,
      blocks: [
        { type: "paragraph", children: [{ type: "text", text: "Hello" }] },
      ],
    },
  };
  const date = "2030-05-01T12:00:00Z";
  const article = {
    id: "draft",
    workspaceId: "ws",
    draftRevisionId: "rev",
    draftVersion: 2,
    content,
    publications: [],
    createdAt: date,
    updatedAt: date,
  };
  const command = {
    expectedVersion: 2,
    connectionId: "cms",
    operation: "create",
    options: { provider: "wix", status: "published" },
    idempotencyKey: "schedule-1",
    scheduledAt: date,
  };
  const receipt = {
    id: "pub",
    articleId: "draft",
    revisionId: "rev",
    revisionNumber: 2,
    connectionId: "cms",
    operation: "create",
    options: command.options,
    status: "queued",
    scheduledAt: date,
    remoteId: null,
    remoteUrl: null,
    remoteLiveId: null,
    error: null,
  };
  const calls: unknown[] = [];
  const path = "/v1/workspaces/ws/articles";
  const cursor = "articles:ws:123:abc";
  await withCliApi(
    async (req, res) => {
      const url = new URL(req.url!, "http://localhost");
      if (
        req.method === "HEAD" &&
        url.pathname === "/" &&
        !req.headers.authorization
      ) {
        res.writeHead(404).end();
        return;
      }
      if (req.headers.authorization !== "Bearer fixture") {
        res.writeHead(401).end();
        return;
      }
      let body = "";
      for await (const chunk of req) {
        body += chunk;
      }
      calls.push([
        req.method,
        url.pathname,
        url.searchParams.get("cursor"),
        body ? JSON.parse(body) : null,
      ]);
      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify(
          req.method === "GET" && url.pathname === path
            ? { data: [], nextCursor: null }
            : url.pathname.endsWith("/publications")
              ? receipt
              : article
        )
      );
    },
    async (run) => {
      const invoke = async (...args: string[]) =>
        JSON.parse((await run("article", ...args)).stdout).data;
      expect(await invoke("list", "--cursor", cursor)).toEqual({
        data: [],
        nextCursor: null,
      });
      expect(await invoke("create", "--file", "-")).toEqual(article);
      expect(await invoke("save", "draft", "--file", "-")).toEqual(article);
      expect(await invoke("publish", "draft", "--file", "-")).toEqual(receipt);
      await expect(invoke("publish", "bad", "--file", "-")).rejects.toThrow();
      expect(calls).toEqual([
        ["GET", path, cursor, null],
        ["POST", path, null, { content, idempotencyKey: "draft-1" }],
        ["PATCH", path + "/draft", null, { expectedVersion: 1, content }],
        ["POST", path + "/draft/publications", null, command],
      ]);
    },
    (args) =>
      JSON.stringify(
        args.includes("bad")
          ? { ...command, options: { provider: "typo", status: "draft" } }
          : args.includes("create")
            ? { content, idempotencyKey: "draft-1" }
            : args.includes("save")
              ? { expectedVersion: 1, content }
              : command
      )
  );
}, 20_000);
