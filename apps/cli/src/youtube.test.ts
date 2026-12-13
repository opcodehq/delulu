import { expect, it } from "vitest";
import { withCliApi } from "./cli-fixture.js";

it("lists categories and edits a private video without replacing its selected revision", async () => {
  const id = "connection_aaaaaaaaaaaa";
  const account = {
    id,
    platform: "YOUTUBE",
    profileId: "channel",
    username: null,
    displayName: null,
    profileImage: null,
    expiresAt: null,
  };
  const settings = {
    platform: "YOUTUBE",
    values: {
      privacy: "PRIVATE",
      madeForKids: true,
      containsSyntheticMedia: true,
      hasPaidProductPlacement: true,
    },
  };
  const scheduledAt = "2032-05-02T12:00:00Z";
  const target = { connectionId: id, groupId: "video", scheduledAt, settings };
  const groups = [
    {
      id: "video",
      isDefault: true,
      segments: [
        {
          text: "Film",
          title: "Summer",
          tags: ["Beach"],
          media: [
            {
              id: "media_aaaaaaaaaaaa",
              thumbnailMediaId: "media_bbbbbbbbbbbb",
              altText: "Wave",
            },
          ],
        },
      ],
    },
  ];
  const post = {
    id: "post_aaaaaaaaaaaa",
    workspaceId: "ws",
    status: "scheduled",
    groups,
    draftVersion: 8,
    draftTargets: [target],
    targets: [
      {
        ...target,
        id: "target",
        status: "pending",
        attempts: 0,
        platformPostId: null,
        platformPostUrl: null,
        postedAt: null,
        error: null,
        settings: {
          platform: "YOUTUBE",
          values: { privacy: "PUBLIC", madeForKids: false },
        },
      },
    ],
    source: "api",
    externalSubmissionId: null,
    createdAt: scheduledAt,
    updatedAt: scheduledAt,
  };
  const writes: unknown[] = [];
  const created: unknown[] = [];
  await withCliApi(
    async (request, response) => {
      response.setHeader("content-type", "application/json");
      const url = new URL(request.url!, "http://localhost");
      if (
        request.method === "GET" &&
        url.pathname === "/v1/workspaces/ws/connections"
      ) {
        response.end(
          JSON.stringify({ data: [account], total: 1, limit: 100, offset: 0 })
        );
      } else if (
        request.method === "GET" &&
        request.url ===
          `/v1/workspaces/ws/connections/${id}/youtube-categories?regionCode=US`
      ) {
        response.end(JSON.stringify([{ id: "27", title: "Education" }]));
      } else if (
        (url.pathname === `/v1/workspaces/ws/posts/${post.id}` &&
          (request.method === "GET" || request.method === "PATCH")) ||
        (url.pathname === "/v1/workspaces/ws/posts" &&
          request.method === "POST")
      ) {
        if (request.method !== "GET") {
          let body = "";
          for await (const chunk of request) {
            body += chunk;
          }
          (request.method === "POST" ? created : writes).push(JSON.parse(body));
        }
        response.end(JSON.stringify(post));
      } else {
        response.writeHead(404).end();
      }
    },
    async (run) => {
      const result = await run("youtube-categories", id, "us");
      expect(JSON.parse(result.stdout).data).toEqual([
        { id: "27", title: "Education" },
      ]);
      await run(
        "post",
        "--draft",
        "--to",
        id,
        "--media",
        "media_aaaaaaaaaaaa",
        "--privacy",
        "PRIVATE",
        "--youtube-category",
        "US:27",
        "--youtube-made-for-kids",
        "true",
        "--youtube-paid-placement",
        "false",
        "--youtube-synthetic-media",
        "false"
      );
      expect(created).toMatchObject([
        {
          intent: "draft",
          groups: [
            {
              segments: [
                { text: "Film", media: [{ id: "media_aaaaaaaaaaaa" }] },
              ],
            },
          ],
          targets: [
            {
              connectionId: id,
              settings: {
                platform: "YOUTUBE",
                values: {
                  privacy: "PRIVATE",
                  madeForKids: true,
                  containsSyntheticMedia: false,
                  hasPaidProductPlacement: false,
                  category: { id: "27", regionCode: "US" },
                },
              },
            },
          ],
        },
      ]);
      const args = [
        "edit",
        post.id,
        "--youtube-synthetic-media",
        "false",
        "--youtube-category",
      ];
      await run(...args, "us:27");
      await run(...args, "us:27");
      await run(...args, "default");
      expect(writes).toHaveLength(2);
      const expected = { ...settings.values, containsSyntheticMedia: false };
      expect(writes[0]).toMatchObject({
        groups,
        expectedDraftVersion: 8,
        replaceSelectedRevision: false,
        targets: [
          {
            ...target,
            settings: {
              platform: "YOUTUBE",
              values: { ...expected, category: { id: "27", regionCode: "US" } },
            },
          },
        ],
      });
      expect(writes[1]).toMatchObject({
        targets: [
          { ...target, settings: { platform: "YOUTUBE", values: expected } },
        ],
      });
      expect(JSON.stringify(writes[1])).not.toContain("category");
      await run(...args, "default", "--youtube-paid-placement", "default");
      expect(writes).toHaveLength(3);
      expect(JSON.stringify(writes[2])).not.toContain(
        "hasPaidProductPlacement"
      );
    },
    ([command]) => (command === "post" ? "Film" : "")
  );
}, 15_000);
