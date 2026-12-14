import { createHmac } from "node:crypto";
import { Effect } from "effect";
import { describe, expect, it } from "vitest";
import {
  fakeCmsHttp,
  rejectedReply,
  run,
  unknownReply,
} from "../test/support/fake-cms-http";
import type { DestinationPublishInput } from "./article-destination";
import {
  makeWixDestination,
  verifyWixSignedInstance,
  wixInstallUrl,
  wixTermPage,
} from "./wix-blog";

const config = {
  appId: "app-id",
  appSecret: "wix-secret",
  redirectUri: "https://app.example.com/articles/wix-callback",
  shareUrlId: "",
};
const instanceId = "6d4b1b1c-1d8f-4b6a-9a50-1c2c7a7e0a11";
const draftId = "894a58a2-dc75-422d-9ca6-00a489750dfd";
const postId = "6f4d3a1e-dec6-4818-b8b0-9fb62862aa5b";
const memberId = "2e1d64d0-1111-4b2c-8f7c-6a6b0c9d0e11";
const connection = {
  provider: "wix" as const,
  siteUrl: "https://example.wixsite.com/blog",
  siteId: "site-1",
  settings: { memberId, memberName: "Ada" },
  credential: instanceId,
};
const content = {
  title: "Launch notes",
  summary: "Summary",
  document: {
    version: 1 as const,
    blocks: [
      {
        type: "paragraph" as const,
        children: [
          { type: "text" as const, text: "Body", marks: ["bold" as const] },
        ],
      },
    ],
  },
  html: "<p><strong>Body</strong></p>",
  resolveAsset: () => undefined,
  featuredImage: { url: "https://cdn.example/cover.png", altText: "Cover" },
};
const token = { access_token: "OauthNG.secret-token" };
const draft = (status: string) => ({
  draftPost: {
    id: draftId,
    title: "Launch notes",
    memberId,
    excerpt: content.summary,
    heroImage: content.featuredImage,
    seoSlug: "launch-notes",
    richContent: {
      nodes: [
        {
          type: "PARAGRAPH",
          nodes: [
            {
              type: "TEXT",
              textData: {
                text: "Body",
                decorations: [{ type: "BOLD", fontWeightValue: 700 }],
              },
            },
          ],
        },
      ],
    },
    status,
    hasUnpublishedChanges: false,
    url: { base: "example.wixsite.com/blog", path: "/post/launch-notes" },
  },
});
const input = (
  overrides: Partial<DestinationPublishInput> = {}
): DestinationPublishInput => ({
  connection,
  operation: "create",
  remoteId: null,
  remoteLiveId: null,
  options: { provider: "wix", status: "published", slug: "launch-notes" },
  content,
  beforeWrite: Effect.void,
  checkpoint: () => Effect.void,
  ...overrides,
});
const signed = (payload: unknown, secret = "wix-secret") => {
  const data = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const signature = createHmac("sha256", secret)
    .update(data)
    .digest("base64url");
  return `${signature}.${data}`;
};

describe("Wix blog client", () => {
  it.each([
    "create",
    "update",
  ] as const)("stops %s if access changed before the write", async (operation) => {
    const http = fakeCmsHttp(token);
    const result = await run(
      makeWixDestination(http.service, config).publish(
        input({
          operation,
          remoteId: operation === "update" ? draftId : null,
          beforeWrite: Effect.fail(unknownReply()),
        })
      )
    );
    expect(result).toMatchObject({
      _tag: "Failure",
      failure: { outcome: "unknown" },
    });
    expect(http.requests).toHaveLength(1);
    expect(http.requests[0]?.url).toContain("/oauth2/token");
  });

  it("builds the external install URL with the state in the post-installation callback", () => {
    const url = new URL(
      wixInstallUrl({ ...config, shareUrlId: "share" }, "s1")
    );
    expect(url.origin + url.pathname).toBe("https://www.wix.com/app-installer");
    expect(url.searchParams.get("appId")).toBe("app-id");
    expect(url.searchParams.get("shareUrlId")).toBe("share");
    const callback = new URL(url.searchParams.get("postInstallationUrl")!);
    expect(callback.origin + callback.pathname).toBe(config.redirectUri);
    expect(callback.searchParams.get("state")).toBe("s1");
  });

  it("trusts an instance only when its signed instance verifies with the app secret", async () => {
    const value = signed({ instanceId, signDate: "2026-12-09T00:00:00Z" });
    expect(await verifyWixSignedInstance("wix-secret", value, instanceId)).toBe(
      true
    );
    expect(await verifyWixSignedInstance("other", value, instanceId)).toBe(
      false
    );
    expect(await verifyWixSignedInstance("wix-secret", value, postId)).toBe(
      false
    );
    expect(
      await verifyWixSignedInstance(
        "wix-secret",
        signed({ instanceId }, "forged"),
        instanceId
      )
    ).toBe(false);
    expect(
      await verifyWixSignedInstance("wix-secret", "garbage", instanceId)
    ).toBe(false);
  });

  it("creates a draft, checkpoints its identity, then publishes and keeps both identities", async () => {
    const http = fakeCmsHttp(
      token,
      draft("UNPUBLISHED"),
      { postId },
      draft("PUBLISHED")
    );
    const checkpoints: string[] = [];
    const receipt = await Effect.runPromise(
      makeWixDestination(http.service, config).publish(
        input({
          checkpoint: (id) =>
            Effect.sync(() => {
              checkpoints.push(id);
            }),
        })
      )
    );
    expect(
      http.requests.map((request) => [request.method, request.url])
    ).toEqual([
      ["POST", "https://www.wixapis.com/oauth2/token"],
      ["POST", "https://www.wixapis.com/blog/v3/draft-posts"],
      [
        "POST",
        `https://www.wixapis.com/blog/v3/draft-posts/${draftId}/publish`,
      ],
      [
        "GET",
        `https://www.wixapis.com/blog/v3/draft-posts/${draftId}?fieldsets=RICH_CONTENT&fieldsets=URL`,
      ],
    ]);
    expect(http.requests[0]!.json).toEqual({
      grant_type: "client_credentials",
      client_id: "app-id",
      client_secret: "wix-secret",
      instance_id: instanceId,
    });
    expect(http.requests[1]!.headers).toEqual({
      authorization: "OauthNG.secret-token",
    });
    const body = http.requests[1]!.json as {
      draftPost: Record<string, unknown>;
      publish: boolean;
    };
    expect(body.publish).toBe(false);
    expect(body.draftPost).toMatchObject({
      title: "Launch notes",
      excerpt: "Summary",
      memberId,
      seoSlug: "launch-notes",
      heroImage: { url: "https://cdn.example/cover.png", altText: "Cover" },
      richContent: {
        nodes: [
          {
            type: "PARAGRAPH",
            nodes: [
              {
                type: "TEXT",
                textData: { text: "Body", decorations: [{ type: "BOLD" }] },
              },
            ],
          },
        ],
      },
    });
    expect(checkpoints).toEqual([draftId]);
    expect(receipt).toEqual({
      remoteId: draftId,
      remoteUrl: "https://example.wixsite.com/blog/post/launch-notes",
      remoteLiveId: postId,
      statusMatches: true,
    });
  });

  it("saves a draft with one write and resumes a checkpointed create without a duplicate draft", async () => {
    const drafted = fakeCmsHttp(token, draft("UNPUBLISHED"));
    expect(
      await Effect.runPromise(
        makeWixDestination(drafted.service, config).publish(
          input({ options: { provider: "wix", status: "draft" } })
        )
      )
    ).toEqual({
      remoteId: draftId,
      remoteUrl: null,
      remoteLiveId: null,
      statusMatches: true,
    });
    expect(drafted.requests).toHaveLength(2);
    const resumed = fakeCmsHttp(
      token,
      draft("UNPUBLISHED"),
      { postId },
      draft("PUBLISHED")
    );
    const receipt = await Effect.runPromise(
      makeWixDestination(resumed.service, config).publish(
        input({ remoteId: draftId })
      )
    );
    expect(resumed.requests.map((request) => request.url)).toEqual([
      "https://www.wixapis.com/oauth2/token",
      `https://www.wixapis.com/blog/v3/draft-posts/${draftId}?fieldsets=RICH_CONTENT&fieldsets=URL`,
      `https://www.wixapis.com/blog/v3/draft-posts/${draftId}/publish`,
      `https://www.wixapis.com/blog/v3/draft-posts/${draftId}?fieldsets=RICH_CONTENT&fieldsets=URL`,
    ]);
    expect(receipt.remoteLiveId).toBe(postId);
  });

  it.each([
    "PUBLISHED",
    "unexpected",
    undefined,
  ])("does not send a publish request after an unconfirmed Wix draft status %s", async (status) => {
    const http = fakeCmsHttp(
      token,
      { draftPost: { id: draftId, status } },
      { postId }
    );
    const checkpoints: string[] = [];
    const result = await run(
      makeWixDestination(http.service, config).publish(
        input({
          checkpoint: (id) =>
            Effect.sync(() => {
              checkpoints.push(id);
            }),
        })
      )
    );
    expect(checkpoints).toEqual([draftId]);
    expect(http.requests).toHaveLength(2);
    expect(result).toMatchObject({
      _tag: "Failure",
      failure: { outcome: "unknown" },
    });
  });

  it("checks the exact unpublished Wix revision before creating a live post or resuming", async () => {
    for (const remoteId of [null, draftId]) {
      for (const change of [
        { title: "Edited" },
        { excerpt: "Other" },
        { status: "PUBLISHED" },
        { memberId: instanceId },
        { seoSlug: "other" },
        { richContent: { nodes: [] } },
        { heroImage: null },
        ...(remoteId ? [{ id: postId }] : []),
      ]) {
        const http = fakeCmsHttp(
          token,
          { draftPost: { ...draft("UNPUBLISHED").draftPost, ...change } },
          { postId }
        );
        const result = await run(
          makeWixDestination(http.service, config).publish(input({ remoteId }))
        );
        expect(result, JSON.stringify(change)).toMatchObject({
          _tag: "Failure",
          failure: { outcome: "unknown" },
        });
        expect(http.requests.some((r) => r.url.endsWith("/publish"))).toBe(
          false
        );
        expect(http.requests[1]?.method).toBe(remoteId ? "GET" : "POST");
      }
    }
  });

  it("rechecks Wix access between reading the saved draft and publishing", async () => {
    const http = fakeCmsHttp(token, draft("UNPUBLISHED"), { postId });
    const beforeWrite = Effect.suspend(() =>
      http.requests.some((r) => r.method === "GET")
        ? Effect.fail(rejectedReply())
        : Effect.void
    );
    const result = await run(
      makeWixDestination(http.service, config).publish(
        input({ remoteId: draftId, beforeWrite })
      )
    );
    expect(result).toMatchObject({
      _tag: "Failure",
      failure: { outcome: "rejected" },
    });
    expect(http.requests.map((r) => r.method)).toEqual(["POST", "GET"]);
  });

  it("does not publish an extra cover added to a saved Wix draft", async () => {
    const http = fakeCmsHttp(token, draft("UNPUBLISHED"), { postId });
    const result = await run(
      makeWixDestination(http.service, config).publish(
        input({
          remoteId: draftId,
          content: { ...content, featuredImage: null },
        })
      )
    );
    expect(result).toMatchObject({
      _tag: "Failure",
      failure: { outcome: "unknown" },
    });
    expect(http.requests.map((r) => r.method)).toEqual(["POST", "GET"]);
  });

  it("keeps a checkpoint uncertain when the Wix draft cannot be inspected", async () => {
    const http = fakeCmsHttp(token, unknownReply());
    const result = await run(
      makeWixDestination(http.service, config).publish(
        input({ remoteId: draftId })
      )
    );
    expect(result).toMatchObject({
      _tag: "Failure",
      failure: { outcome: "unknown" },
    });
    expect(http.requests.map((r) => r.method)).toEqual(["POST", "GET"]);
  });

  it("keeps both Wix IDs without claiming success when publication cannot be confirmed", async () => {
    const live = draft("PUBLISHED").draftPost;
    for (const response of [
      rejectedReply(),
      { draftPost: { ...live, id: postId } },
      { draftPost: { ...live, title: "Another edit" } },
      { draftPost: { ...live, hasUnpublishedChanges: true } },
      { draftPost: { ...live, hasUnpublishedChanges: undefined } },
    ]) {
      const http = fakeCmsHttp(
        token,
        draft("UNPUBLISHED"),
        { postId },
        response
      );
      const receipt = await Effect.runPromise(
        makeWixDestination(http.service, config).publish(input())
      );
      expect(receipt).toEqual({
        remoteId: draftId,
        remoteLiveId: postId,
        remoteUrl: null,
        statusMatches: false,
      });
      expect(http.requests.map((r) => r.method)).toEqual([
        "POST",
        "POST",
        "POST",
        "GET",
      ]);
    }
  });

  it("preserves the publish receipt without reading after access is revoked", async () => {
    const http = fakeCmsHttp(token, draft("UNPUBLISHED"), { postId });
    const beforeWrite = Effect.suspend(() =>
      http.requests.some((r) => r.url.endsWith("/publish"))
        ? Effect.fail(rejectedReply())
        : Effect.void
    );
    expect(
      await Effect.runPromise(
        makeWixDestination(http.service, config).publish(input({ beforeWrite }))
      )
    ).toEqual({
      remoteId: draftId,
      remoteLiveId: postId,
      remoteUrl: null,
      statusMatches: false,
    });
    expect(http.requests.map((r) => r.method)).toEqual([
      "POST",
      "POST",
      "POST",
    ]);
  });

  it("checks for unpublished changes even when PATCH echoes the requested content", async () => {
    for (const hasUnpublishedChanges of [true, undefined]) {
      const http = fakeCmsHttp(
        token,
        {
          draftPost: { ...draft("PUBLISHED").draftPost, hasUnpublishedChanges },
        },
        draft("PUBLISHED")
      );
      const receipt = await Effect.runPromise(
        makeWixDestination(http.service, config).publish(
          input({
            operation: "update",
            remoteId: draftId,
            remoteLiveId: postId,
          })
        )
      );
      expect(receipt.statusMatches).toBe(hasUnpublishedChanges === undefined);
      expect(http.requests.map((r) => r.method)).toEqual(
        hasUnpublishedChanges ? ["POST", "PATCH"] : ["POST", "PATCH", "GET"]
      );
    }
  });

  it("reads incomplete Wix update receipts without replaying the PATCH", async () => {
    for (const response of [draft("PUBLISHED"), rejectedReply()]) {
      const http = fakeCmsHttp(
        token,
        { draftPost: { id: draftId, status: "PUBLISHED" } },
        response
      );
      const result = await run(
        makeWixDestination(http.service, config).publish(
          input({
            operation: "update",
            remoteId: draftId,
            remoteLiveId: postId,
          })
        )
      );
      expect(http.requests.map((r) => r.method)).toEqual([
        "POST",
        "PATCH",
        "GET",
      ]);
      expect(result).toMatchObject(
        "draftPost" in response
          ? {
              _tag: "Success",
              success: {
                remoteId: draftId,
                remoteLiveId: postId,
                statusMatches: true,
              },
            }
          : { _tag: "Failure", failure: { outcome: "unknown" } }
      );
    }
  });

  it("reports a Wix update with a different title as unconfirmed", async () => {
    const http = fakeCmsHttp(token, {
      draftPost: { ...draft("PUBLISHED").draftPost, title: "Other" },
    });
    const result = await Effect.runPromise(
      makeWixDestination(http.service, config).publish(
        input({ operation: "update", remoteId: draftId, remoteLiveId: postId })
      )
    );
    expect(result).toMatchObject({
      remoteId: draftId,
      remoteLiveId: postId,
      statusMatches: false,
    });
  });

  it("never checkpoints or publishes a malformed draft ID and rejects invalid live IDs", async () => {
    const invalid = fakeCmsHttp(token, {
      draftPost: { id: "", status: "UNPUBLISHED" },
    });
    const ids: string[] = [];
    const result = await run(
      makeWixDestination(invalid.service, config).publish(
        input({
          checkpoint: (id) =>
            Effect.sync(() => {
              ids.push(id);
            }),
        })
      )
    );
    expect(result).toMatchObject({
      _tag: "Failure",
      failure: { outcome: "unknown" },
    });
    expect(ids).toEqual([]);
    expect(invalid.requests).toHaveLength(2);
    const lost = fakeCmsHttp(token, draft("UNPUBLISHED"), { postId: "" });
    expect(
      await run(makeWixDestination(lost.service, config).publish(input()))
    ).toMatchObject({
      _tag: "Failure",
      failure: { outcome: "unknown" },
    });
  });

  it("distinguishes a rejected publish step, a lost publish response and a failed token", async () => {
    const rejected = await run(
      makeWixDestination(
        fakeCmsHttp(token, draft("UNPUBLISHED"), rejectedReply()).service,
        config
      ).publish(input())
    );
    expect(rejected).toMatchObject({
      _tag: "Failure",
      failure: {
        outcome: "rejected",
        message: expect.stringContaining("same draft"),
      },
    });
    const lost = await run(
      makeWixDestination(
        fakeCmsHttp(token, draft("UNPUBLISHED"), unknownReply()).service,
        config
      ).publish(input())
    );
    expect(lost).toMatchObject({
      _tag: "Failure",
      failure: { outcome: "unknown" },
    });
    const lostCreate = await run(
      makeWixDestination(
        fakeCmsHttp(token, { draftPost: {} }).service,
        config
      ).publish(input())
    );
    expect(lostCreate).toMatchObject({
      _tag: "Failure",
      failure: { outcome: "unknown" },
    });
    const tokenFailure = await run(
      makeWixDestination(fakeCmsHttp(unknownReply()).service, config).publish(
        input()
      )
    );
    expect(tokenFailure).toMatchObject({
      _tag: "Failure",
      failure: { outcome: "rejected" },
    });
    if (tokenFailure._tag === "Failure") {
      expect(tokenFailure.failure.message).not.toContain("wix-secret");
    }
  });

  it("updates the draft explicitly and applies it to the live post only when publishing", async () => {
    const http = fakeCmsHttp(
      token,
      draft("PUBLISHED"),
      token,
      draft("PUBLISHED")
    );
    const destination = makeWixDestination(http.service, config);
    const published = await Effect.runPromise(
      destination.publish(
        input({ operation: "update", remoteId: draftId, remoteLiveId: postId })
      )
    );
    expect(http.requests[1]).toMatchObject({
      method: "PATCH",
      url: `https://www.wixapis.com/blog/v3/draft-posts/${draftId}`,
      json: { action: "UPDATE_PUBLISH", draftPost: { id: draftId } },
    });
    expect(published).toMatchObject({
      remoteLiveId: postId,
      statusMatches: true,
    });
    await Effect.runPromise(
      destination.publish(
        input({
          operation: "update",
          remoteId: draftId,
          options: { provider: "wix", status: "draft" },
        })
      )
    );
    expect(http.requests[3]?.json).toMatchObject({ action: "UPDATE" });
  });

  it("checks the encoded Wix draft size before requesting a token", async () => {
    for (const character of ["語", "a"]) {
      const http = fakeCmsHttp(rejectedReply());
      const result = await run(
        makeWixDestination(http.service, config).publish(
          input({
            content: {
              ...content,
              document: {
                version: 1,
                blocks: [
                  {
                    type: "paragraph",
                    children: [
                      { type: "text", text: character.repeat(140_000) },
                    ],
                  },
                ],
              },
            },
          })
        )
      );
      if (character === "語") {
        expect(result).toMatchObject({
          _tag: "Failure",
          failure: {
            outcome: "rejected",
            message: "This article exceeds the Wix draft post size limit",
          },
        });
        expect(http.requests).toHaveLength(0);
      } else {
        expect(http.requests.map((r) => r.url)).toEqual([
          "https://www.wixapis.com/oauth2/token",
        ]);
      }
    }
  });

  it("enforces Wix limits and refuses inline code instead of dropping it", () => {
    const destination = makeWixDestination(fakeCmsHttp().service, config);
    const options = { provider: "wix" as const, status: "draft" as const };
    expect(destination.validate(content, options)).toBeNull();
    expect(
      destination.validate({ ...content, title: "x".repeat(201) }, options)
    ).toContain("200");
    expect(
      destination.validate({ ...content, summary: "x".repeat(501) }, options)
    ).toContain("500");
    expect(
      destination.validate(
        {
          ...content,
          document: {
            version: 1,
            blocks: [
              {
                type: "list",
                ordered: false,
                items: [[{ type: "text", text: "x", marks: ["code"] }]],
              },
            ],
          },
        },
        options
      )
    ).toContain("inline code");
    expect(destination.normalizeRemoteId(draftId.toUpperCase())).toBe(draftId);
    expect(destination.normalizeRemoteId("42")).toBeNull();
  });

  it("only reconciles unpublished edits on an existing live post for draft updates", async () => {
    for (const operation of ["create", "update"] as const) {
      for (const hasUnpublishedChanges of [true, false, undefined]) {
        const http = fakeCmsHttp(token, {
          draftPost: { ...draft("PUBLISHED").draftPost, hasUnpublishedChanges },
        });
        const receipt = await Effect.runPromise(
          makeWixDestination(http.service, config).verify({
            connection,
            remoteId: draftId,
            content,
            operation,
            options: { provider: "wix", status: "draft", slug: "launch-notes" },
          })
        );
        expect(receipt.matches).toBe(
          operation === "update" && hasUnpublishedChanges === true
        );
        expect(receipt.remoteUrl).toBeNull();
        expect(http.requests.map((r) => r.method)).toEqual(["POST", "GET"]);
      }
    }
  });

  it("verifies the draft post by title, rich text and status", async () => {
    const remote = {
      draftPost: {
        ...draft("PUBLISHED").draftPost,
        memberId,
        excerpt: content.summary,
        heroImage: content.featuredImage,
        richContent: {
          nodes: [
            {
              type: "PARAGRAPH",
              id: "server-id",
              nodes: [
                {
                  type: "TEXT",
                  textData: {
                    text: "Body",
                    decorations: [{ type: "BOLD", fontWeightValue: 700 }],
                  },
                },
              ],
            },
          ],
          metadata: { version: 1 },
        },
      },
    };
    for (const change of [
      { excerpt: "Other" },
      { memberId: instanceId },
      {
        heroImage: { ...content.featuredImage, url: "https://wrong.example/x" },
      },
      {
        richContent: {
          nodes: [
            {
              type: "PARAGRAPH",
              nodes: [
                {
                  type: "TEXT",
                  textData: {
                    text: "Body",
                    decorations: [
                      {
                        type: "LINK",
                        linkData: { link: { url: "https://wrong.example" } },
                      },
                    ],
                  },
                },
              ],
            },
          ],
        },
      },
    ]) {
      const dest = makeWixDestination(
        fakeCmsHttp(token, { draftPost: { ...remote.draftPost, ...change } })
          .service,
        config
      );
      expect(
        (
          await Effect.runPromise(
            dest.verify({
              ...input(),
              options: { provider: "wix", status: "published" },
              remoteId: draftId,
            })
          )
        ).matches,
        JSON.stringify(change)
      ).toBe(false);
    }
    const http = fakeCmsHttp(token, remote, token, {
      draftPost: { ...remote.draftPost, status: "UNPUBLISHED" },
    });
    const destination = makeWixDestination(http.service, config);
    const verifyInput = {
      connection,
      remoteId: draftId,
      options: { provider: "wix" as const, status: "published" as const },
      content,
    };
    expect(await Effect.runPromise(destination.verify(verifyInput))).toEqual({
      matches: true,
      remoteUrl: "https://example.wixsite.com/blog/post/launch-notes",
      remoteLiveId: null,
    });
    expect(http.requests[1]?.url).toBe(
      `https://www.wixapis.com/blog/v3/draft-posts/${draftId}?fieldsets=RICH_CONTENT&fieldsets=URL`
    );
    expect(
      (await Effect.runPromise(destination.verify(verifyInput))).matches
    ).toBe(false);
  });
});

describe("Wix category and tag selection", () => {
  const category = "713b0221-bbd2-4b1d-b881-8ef70d2afed0";
  const tag = "ee1b1df3-14e3-4ae1-9e55-3f7cb93b5f1b";
  const tag2 = "57c76e39-ef1f-4505-b97b-b47edbd22b34";
  const terms = { categoryIds: [category], tagIds: [tag, tag2] };
  const options = {
    provider: "wix" as const,
    status: "published" as const,
    ...terms,
  };
  const categories = { categories: [{ id: category }] };
  const tags = { tags: [{ id: tag2 }, { id: tag }] };
  const selected = (status: string) => ({
    draftPost: { ...draft(status).draftPost, ...terms, tagIds: [tag2, tag] },
  });
  it("checks the selected site in two bounded queries and confirms both lists after publishing", async () => {
    const http = fakeCmsHttp(
      token,
      categories,
      tags,
      selected("UNPUBLISHED"),
      { postId },
      selected("PUBLISHED")
    );
    const receipt = await Effect.runPromise(
      makeWixDestination(http.service, config).publish(input({ options }))
    );
    expect(receipt.statusMatches).toBe(true);
    for (const [index, name, ids] of [
      [1, "categories", terms.categoryIds],
      [2, "tags", terms.tagIds],
    ] as const) {
      expect(http.requests[index]).toMatchObject({
        method: "POST",
        url: "https://www.wixapis.com/blog/v3/" + name + "/query",
        headers: { authorization: token.access_token },
        json: {
          query: {
            filter: { id: { $in: ids } },
            paging: { limit: ids.length },
          },
        },
      });
    }
    expect(http.requests[3]?.json).toMatchObject({
      draftPost: terms,
      publish: false,
    });
    expect(http.remaining()).toBe(0);
  });
  it("never writes if a selected category or tag is missing, duplicated or inaccessible", async () => {
    for (const replies of [
      [{ categories: [] }],
      [categories, { tags: [{ id: tag }, { id: tag }] }],
      [categories, rejectedReply()],
      [categories, { tags: [{ id: tag }, { id: category }] }],
    ]) {
      const http = fakeCmsHttp(token, ...replies);
      const result = await run(
        makeWixDestination(http.service, config).publish(
          input({ options, operation: "update", remoteId: draftId })
        )
      );
      expect(result).toMatchObject({
        _tag: "Failure",
        failure: { outcome: "rejected" },
      });
      expect(http.requests.some((r) => r.url.includes("draft-posts"))).toBe(
        false
      );
    }
  });
  it("rechecks the claim between term lookups and before the update", async () => {
    for (const stop of [1, 2, 3]) {
      const http = fakeCmsHttp(token, categories, tags, selected("PUBLISHED"));
      const result = await run(
        makeWixDestination(http.service, config).publish(
          input({
            options,
            operation: "update",
            remoteId: draftId,
            beforeWrite: Effect.suspend(() =>
              http.requests.length === stop
                ? Effect.fail(rejectedReply())
                : Effect.void
            ),
          })
        )
      );
      expect(result._tag).toBe("Failure");
      expect(http.requests).toHaveLength(stop);
    }
  });
  it("refuses to publish an existing draft or reconcile a revision after Wix drops a selection", async () => {
    for (const change of [
      { categoryIds: [] },
      { tagIds: [tag] },
      { tagIds: [tag, tag] },
      { categoryIds: [tag] },
    ]) {
      const changed = {
        draftPost: { ...selected("PUBLISHED").draftPost, ...change },
      };
      const http = fakeCmsHttp(
        token,
        categories,
        tags,
        { draftPost: { ...changed.draftPost, status: "UNPUBLISHED" } },
        token,
        changed
      );
      const adapter = makeWixDestination(http.service, config);
      const result = await run(
        adapter.publish(input({ options, remoteId: draftId }))
      );
      expect(result).toMatchObject({
        _tag: "Failure",
        failure: { outcome: "unknown" },
      });
      expect(http.requests.some((r) => r.url.endsWith("/publish"))).toBe(false);
      const verified = await Effect.runPromise(
        adapter.verify({ connection, content, remoteId: draftId, options })
      );
      expect(verified.matches).toBe(false);
    }
  });
  it("includes both lists in a single update and checks its receipt", async () => {
    const http = fakeCmsHttp(token, categories, tags, selected("PUBLISHED"));
    const result = await Effect.runPromise(
      makeWixDestination(http.service, config).publish(
        input({ options, operation: "update", remoteId: draftId })
      )
    );
    expect(result.statusMatches).toBe(true);
    expect(http.requests[3]).toMatchObject({
      method: "PATCH",
      json: { draftPost: terms, action: "UPDATE_PUBLISH" },
    });
  });
});

describe("Wix tag discovery", () => {
  const tag = { id: postId, label: " Design " };
  const page = (reply: unknown) =>
    wixTermPage(fakeCmsHttp(reply).service, "token", "tags", 0);
  it.each([
    { tags: [{ id: postId }] },
    { tags: [tag, tag] },
    { tags: [tag], pagingMetadata: { count: 2 } },
    { tags: [tag], pagingMetadata: { offset: 1 } },
    { tags: [tag], pagingMetadata: { total: 0 } },
    { tags: [], pagingMetadata: { total: 1 } },
  ])("rejects inconsistent tags or paging metadata %#", async (reply) => {
    expect((await run(page(reply)))._tag).toBe("Failure");
  });
  it("stops on empty and short pages and continues a full page without totals", async () => {
    expect(await Effect.runPromise(page({ tags: [] }))).toMatchObject({
      items: [],
      nextOffset: null,
    });
    expect(await Effect.runPromise(page({ tags: [tag] }))).toMatchObject({
      items: [{ id: postId, name: "Design" }],
      nextOffset: null,
    });
    const tags = Array.from({ length: 50 }, (_, i) => ({
      ...tag,
      id: postId.slice(0, -2) + String(i).padStart(2, "0"),
    }));
    expect(await Effect.runPromise(page({ tags }))).toMatchObject({
      nextOffset: 50,
    });
  });
});
