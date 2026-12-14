import { expect, it } from "vitest";
import { withCliApi } from "./cli-fixture.js";

it("keys CLI draft replays by Farcaster channel", async () => {
  const account = {
    id: "connection_aaaaaaaaaaaa",
    platform: "FARCASTER",
    profileId: "42",
    username: null,
    displayName: null,
    profileImage: null,
    expiresAt: null,
  };
  const result = {
    id: "post_aaaaaaaaaaaa",
    workspaceId: "ws",
    status: "draft",
    source: "api",
    externalSubmissionId: null,
    createdAt: "2030-01-01T00:00:00Z",
    updatedAt: "2030-01-01T00:00:00Z",
    draftVersion: 3,
    groups: [
      {
        id: "original",
        isDefault: true,
        segments: [{ text: "Hello", media: [] }],
      },
    ],
    draftTargets: [
      {
        connectionId: account.id,
        groupId: "original",
        scheduledAt: null,
        settings: { platform: "FARCASTER", values: { channelId: "garden" } },
      },
    ],
    targets: [],
  };
  const writes: unknown[] = [];
  await withCliApi(
    async (request, response) => {
      const path = new URL(request.url!, "http://localhost").pathname;
      response.setHeader("content-type", "application/json");
      if (
        request.method === "GET" &&
        path === "/v1/workspaces/ws/connections"
      ) {
        response.end(
          JSON.stringify({ data: [account], total: 1, limit: 100, offset: 0 })
        );
      } else if (
        (request.method === "POST" && path === "/v1/workspaces/ws/posts") ||
        (request.method === "PATCH" &&
          path === "/v1/workspaces/ws/posts/" + result.id)
      ) {
        let body = "";
        for await (const chunk of request) {
          body += chunk;
        }
        writes.push(JSON.parse(body));
        response.end(JSON.stringify(result));
      } else if (
        request.method === "GET" &&
        path === "/v1/workspaces/ws/posts/" + result.id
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
        account.id,
        "--farcaster-channel",
      ];
      for (const channel of ["garden", "garden", "art"]) {
        await run(...args, channel);
      }
      expect(writes).toMatchObject(
        ["garden", "art"].map((channelId) => ({
          targets: [
            {
              connectionId: account.id,
              settings: { platform: "FARCASTER", values: { channelId } },
            },
          ],
        }))
      );
      const clear = ["edit", result.id, "--clear-farcaster-channel"];
      await expect(
        run(...clear, "--farcaster-channel", "garden")
      ).rejects.toThrow();
      await run(...clear);
      expect(writes).toHaveLength(3);
      expect(writes[2]).toMatchObject({
        expectedDraftVersion: 3,
        groups: result.groups,
      });
      expect(writes[2]).toHaveProperty("targets.0.settings.values", {});
    },
    (args) => (args[0] === "post" ? "Hello" : "")
  );
}, 15_000);
