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
    options: {
      provider: "wix",
      status: "published",
      categoryIds: ["713b0221-bbd2-4b1d-b881-8ef70d2afed0"],
      tagIds: ["ee1b1df3-14e3-4ae1-9e55-3f7cb93b5f1b"],
    },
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

it("discovers Webflow fields and configures only the selected CMS site", async () => {
  const path = "/v1/workspaces/ws/cms-connections/cms";
  const selection = {
    provider: "webflow",
    collectionId: "collection",
    bodyField: "body",
    summaryField: "excerpt",
  };
  const fields = {
    provider: "webflow",
    collections: [{ id: "collection", name: "News" }],
    fields: [{ slug: "body", name: "Body", type: "RichText", required: true }],
  };
  const site = {
    id: "cms",
    workspaceId: "ws",
    provider: "webflow",
    name: "Site",
    siteUrl: "https://site.test",
    canPublish: true,
    destination: "Collection: News",
    ready: true,
    connectedAt: "2030-01-01T00:00:00Z",
  };
  const requests: unknown[] = [];
  await withCliApi(
    async (req, res) => {
      let body = "";
      for await (const chunk of req) {
        body += chunk;
      }
      requests.push([req.method, req.url, body ? JSON.parse(body) : null]);
      res.setHeader("content-type", "application/json");
      if (
        req.method === "GET" &&
        req.url === path + "/destination-choices?collectionId=collection"
      ) {
        res.end(JSON.stringify(fields));
      } else if (req.method === "PUT" && req.url === path + "/destination") {
        res.end(JSON.stringify(site));
      } else {
        res.writeHead(404).end();
      }
    },
    async (run) => {
      const invoke = async (...args: string[]) =>
        JSON.parse((await run("article", ...args)).stdout).data;
      expect(
        await invoke("choices", "cms", "--collection-id", "collection")
      ).toEqual(fields);
      expect(await invoke("configure", "cms", "--file", "-")).toEqual(site);
      await expect(invoke("configure", "bad", "--file", "-")).rejects.toThrow();
      await expect(invoke("choices", "../other")).rejects.toThrow();
      expect(requests).toEqual([
        ["GET", path + "/destination-choices?collectionId=collection", null],
        ["PUT", path + "/destination", selection],
      ]);
    },
    (args) =>
      JSON.stringify(
        args.includes("bad") ? { ...selection, memberId: "wrong" } : selection
      )
  );
}, 20_000);

it("lists one Wix tag page and rejects cross-provider choices before HTTP", async () => {
  const requests: string[] = [];
  const page = {
    provider: "wix",
    members: [],
    terms: {
      kind: "tags",
      offset: 50,
      nextOffset: null,
      items: [{ id: "ee1b1df3-14e3-4ae1-9e55-3f7cb93b5f1b", name: "Studio" }],
    },
  };
  await withCliApi(
    async (req, res) => {
      requests.push(req.url!);
      if (
        req.method !== "GET" ||
        req.url !==
          "/v1/workspaces/ws/cms-connections/site/destination-choices?wixTerms=tags&offset=50"
      ) {
        res.writeHead(404).end();
        return;
      }
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(page));
    },
    async (run) => {
      const args = [
        "article",
        "choices",
        "site",
        "--wix-terms",
        "tags",
        "--offset",
        "50",
      ];
      expect(JSON.parse((await run(...args)).stdout).data).toEqual(page);
      await expect(run(...args, "--collection-id", "wrong")).rejects.toThrow();
      await expect(run(...args.slice(0, -1), "-1")).rejects.toThrow();
      expect(requests).toHaveLength(1);
    }
  );
}, 20_000);
