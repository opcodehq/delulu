import { expect, it } from "vitest";
import { withCliApi } from "./cli-fixture.js";

it("resolves a reply before creating a draft and keeps a replay from resolving the handle again", async () => {
  const id = "connection_aaaaaaaaaaaa";
  const account = {
    id,
    platform: "BLUESKY",
    username: null,
    displayName: null,
    profileImage: null,
    expiresAt: null,
    profileId: "writer",
  };
  const link = "https://bsky.app/profile/author.example/post/parent";
  const post = {
    uri: "at://did:plc:u5cwb2mwiv2bfq53cjufe6yn/app.bsky.feed.post/parent",
    cid: "bafyreig2fjxi3rptqdgylg7e5hmjl6mcke7rn2b6cugzlqq3i4zu6rq52q",
  };
  const root = { ...post, uri: post.uri.replace("parent", "root") };
  const result = {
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
  const writes: unknown[] = [];
  const lookups: string[] = [];
  await withCliApi(
    async (request, response) => {
      const url = new URL(request.url!, "http://localhost");
      response.setHeader("content-type", "application/json");
      if (
        request.method === "GET" &&
        url.pathname === "/v1/workspaces/ws/connections"
      ) {
        response.end(
          JSON.stringify({ data: [account], total: 1, limit: 100, offset: 0 })
        );
      } else if (
        request.method === "GET" &&
        url.pathname === `/v1/workspaces/ws/connections/${id}/bluesky-post`
      ) {
        lookups.push(url.searchParams.get("link")!);
        response.end(
          JSON.stringify({
            post,
            root,
            handle: "author.example",
            text: "Source",
          })
        );
      } else if (
        request.method === "POST" &&
        url.pathname === "/v1/workspaces/ws/posts"
      ) {
        let body = "";
        for await (const chunk of request) {
          body += chunk;
        }
        writes.push(JSON.parse(body));
        response.end(JSON.stringify(result));
      } else if (
        request.method === "GET" &&
        url.pathname === `/v1/workspaces/ws/posts/${result.id}`
      ) {
        response.end(JSON.stringify(result));
      } else {
        response.writeHead(404).end();
      }
    },
    async (run) => {
      const args = [
        "post",
        "--draft",
        "--to",
        id,
        "--bluesky-card",
        "https://example.test",
        "--bluesky-card-title",
        "Read more",
        "--bluesky-reply",
        link,
        "--bluesky-languages",
        "hi",
      ];
      await expect(run(...args, "--bluesky-quote", link)).rejects.toThrow();
      await run(...args);
      await run(...args);
      expect(lookups).toEqual([link]);
      expect(writes).toMatchObject([
        {
          targets: [
            {
              connectionId: id,
              settings: {
                platform: "BLUESKY",
                values: {
                  card: { uri: "https://example.test", title: "Read more" },
                  languages: ["hi"],
                  reference: { kind: "reply", post, root },
                },
              },
            },
          ],
        },
      ]);
    },
    () => "A reply"
  );
}, 15_000);
