import { expect, it } from "vitest";
import { withCliApi } from "./cli-fixture.js";

it("discovers Pinterest sections and binds the board, section and link to the replay key", async () => {
  const id = "connection_aaaaaaaaaaaa";
  const account = {
    id,
    platform: "PINTEREST",
    profileId: "author",
    username: null,
    displayName: null,
    profileImage: null,
    expiresAt: null,
  };
  const connections = "/v1/workspaces/ws/connections";
  const posts = "/v1/workspaces/ws/posts";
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
  await withCliApi(
    async (request, response) => {
      response.setHeader("content-type", "application/json");
      const url = new URL(request.url!, "http://localhost");
      if (request.method === "GET" && url.pathname === connections) {
        response.end(
          JSON.stringify({ data: [account], total: 1, limit: 100, offset: 0 })
        );
      } else if (
        request.method === "GET" &&
        url.pathname === connections + "/" + id + "/pinterest-destinations" &&
        url.searchParams.get("boardId") === "222" &&
        url.searchParams.get("bookmark") === "a+/="
      ) {
        response.end(
          JSON.stringify({
            items: [{ id: "333", name: "Markets" }],
            bookmark: null,
          })
        );
      } else if (request.method === "POST" && url.pathname === posts) {
        let body = "";
        for await (const chunk of request) {
          body += chunk;
        }
        writes.push(JSON.parse(body));
        response.end(JSON.stringify(result));
      } else if (
        request.method === "GET" &&
        url.pathname === posts + "/" + result.id
      ) {
        response.end(JSON.stringify(result));
      } else {
        response.writeHead(404).end();
      }
    },
    async (run) => {
      const lookup = await run(
        "pinterest-destinations",
        id,
        "--board",
        "222",
        "--bookmark",
        "a+/="
      );
      expect(JSON.parse(lookup.stdout).data.items).toEqual([
        { id: "333", name: "Markets" },
      ]);
      const args = [
        "post",
        "--draft",
        "--to",
        id,
        "--media",
        "media_aaaaaaaaaaaa",
        "--pinterest-link",
        "https://example.test",
        "--pinterest-board",
      ];
      await expect(run(...args, "invalid")).rejects.toThrow();
      await run(...args, "222", "--pinterest-section", "333");
      await run(...args, "222", "--pinterest-section", "333");
      await run(...args, "999");
      expect(writes).toMatchObject([
        {
          targets: [
            {
              connectionId: id,
              settings: {
                platform: "PINTEREST",
                values: {
                  boardId: "222",
                  boardSectionId: "333",
                  destinationLink: "https://example.test",
                },
              },
            },
          ],
        },
        { targets: [{ settings: { values: { boardId: "999" } } }] },
      ]);
    },
    (args) => (args[0] === "post" ? "Trip report" : "")
  );
}, 20_000);
