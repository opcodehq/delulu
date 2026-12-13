import { expect, it } from "vitest";
import { withCliApi } from "./cli-fixture.js";

it("lists later accounts and rejects an ambiguous platform before creating a post", async () => {
  const ids = ["connection_aaaaaaaaaaaa", "connection_bbbbbbbbbbbb"];
  const post = {
    id: "post_aaaaaaaaaaaa",
    workspaceId: "ws",
    status: "draft",
    source: "api",
    externalSubmissionId: null,
    createdAt: "2030-01-01T00:00:00Z",
    updatedAt: "2030-01-01T00:00:00Z",
    groups: [],
    targets: [],
  };
  const offsets: number[] = [];
  const writes: unknown[] = [];
  await withCliApi(
    async (req, res) => {
      const url = new URL(req.url!, "http://localhost");
      res.setHeader("content-type", "application/json");
      if (
        req.method === "GET" &&
        url.pathname === "/v1/workspaces/ws/connections"
      ) {
        const offset = Number(url.searchParams.get("offset"));
        offsets.push(offset);
        const data = ids.slice(offset, offset + 1).map((id) => ({
          id,
          platform: "LINKEDIN",
          profileId: id,
          username: null,
          displayName: null,
          profileImage: null,
          expiresAt: null,
        }));
        res.end(JSON.stringify({ data, total: 2, limit: 1, offset }));
      } else if (
        req.method === "POST" &&
        url.pathname === "/v1/workspaces/ws/posts"
      ) {
        let body = "";
        for await (const chunk of req) {
          body += chunk;
        }
        writes.push(JSON.parse(body));
        res.end(JSON.stringify(post));
      } else if (
        req.method === "GET" &&
        url.pathname === "/v1/workspaces/ws/posts/" + post.id
      ) {
        res.end(JSON.stringify(post));
      } else {
        res.writeHead(404).end();
      }
    },
    async (run) => {
      expect((await run("accounts", "--full")).stdout).toContain(ids[1]);
      expect(offsets).toEqual([0, 1]);
      await expect(
        run("post", "--draft", "--to", "linkedin")
      ).rejects.toMatchObject({ code: 2 });
      expect(writes).toEqual([]);
      expect((await run("post", "--draft", "--to", ids[1]!)).stdout).toContain(
        post.id
      );
      expect(writes).toMatchObject([{ targets: [{ connectionId: ids[1] }] }]);
    },
    ([cmd]) => (cmd === "post" ? "Hello" : "")
  );
}, 15_000);
