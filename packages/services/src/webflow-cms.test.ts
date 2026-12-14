import { Effect } from "effect";
import { describe, expect, it } from "vitest";
import { fakeCmsHttp, run, unknownReply } from "../test/support/fake-cms-http";
import type { DestinationPublishInput } from "./article-destination";
import {
  exchangeWebflowCode,
  makeWebflowDestination,
  mapWebflowFields,
  webflowAuthorizeUrl,
  webflowSites,
} from "./webflow-cms";

const config = {
  clientId: "client",
  clientSecret: "webflow-secret",
  redirectUri: "https://app.example.com/articles/webflow-callback",
};
const collectionId = "580e63fc8c9a982ac9b8b745";
const itemId = "580e64008c9a982ac9b8b754";
const settings = {
  collectionId,
  collectionName: "Posts",
  collectionSlug: "posts",
  body: "post-body",
  summary: { slug: "post-summary", type: "RichText" },
  image: "main-image",
};
const connection = {
  provider: "webflow" as const,
  siteUrl: "https://www.example.com",
  siteId: "site-1",
  settings,
  credential: "webflow-secret-token",
};
const content = {
  title: "Launch Notes: Día 1",
  summary: "A <summary>",
  document: {
    version: 1 as const,
    blocks: [
      {
        type: "paragraph" as const,
        children: [{ type: "text" as const, text: "Body" }],
      },
    ],
  },
  html: "<p>Body</p>",
  resolveAsset: () => undefined,
  featuredImage: { url: "https://cdn.example/cover.png", altText: "Cover" },
};
const item = (isDraft: boolean, lastPublished: string | null = null) => ({
  id: itemId,
  isDraft,
  lastPublished,
  fieldData: {
    name: "Launch Notes: Día 1",
    slug: "launch-notes-dia-1",
    "post-body": '<p id="x">Body</p>',
    "post-summary": "<p>A &lt;summary&gt;</p>",
    "main-image": { url: content.featuredImage.url, alt: "Cover" },
  },
});
const input = (
  overrides: Partial<DestinationPublishInput> = {}
): DestinationPublishInput => ({
  connection,
  operation: "create",
  remoteId: null,
  remoteLiveId: null,
  options: { provider: "webflow", status: "draft" },
  content,
  beforeWrite: Effect.void,
  checkpoint: () => Effect.void,
  ...overrides,
});
const collection = {
  id: collectionId,
  name: "Posts",
  slug: "posts",
  fields: [
    { slug: "name", type: "PlainText", required: true },
    { slug: "slug", type: "PlainText", required: true },
    { slug: "post-body", type: "RichText", required: true },
    { slug: "post-summary", type: "PlainText", required: false },
    { slug: "main-image", type: "Image", required: false },
    { slug: "category", type: "Reference", required: false },
  ],
};

describe("Webflow CMS client", () => {
  it.each([
    "create",
    "update",
  ] as const)("stops %s if access changed before the write", async (operation) => {
    const http = fakeCmsHttp();
    const result = await run(
      makeWebflowDestination(http.service).publish(
        input({
          operation,
          remoteId: operation === "update" ? itemId : null,
          beforeWrite: Effect.fail(unknownReply()),
        })
      )
    );
    expect(result).toMatchObject({
      _tag: "Failure",
      failure: { outcome: "unknown" },
    });
    expect(http.requests).toHaveLength(0);
  });

  it("requests CMS and site scopes and exchanges the code on the fixed API host", async () => {
    const url = new URL(webflowAuthorizeUrl(config, "s1"));
    expect(url.origin + url.pathname).toBe(
      "https://webflow.com/oauth/authorize"
    );
    expect(url.searchParams.get("scope")).toBe("cms:read cms:write sites:read");
    expect(url.searchParams.get("state")).toBe("s1");
    const http = fakeCmsHttp(
      { access_token: "token", token_type: "bearer" },
      {
        sites: [
          {
            id: "site-1",
            displayName: "Marketing",
            shortName: "marketing",
            customDomains: [{ url: "www.example.com" }],
          },
          { id: "site-2", shortName: "lab" },
        ],
      }
    );
    expect(
      await Effect.runPromise(exchangeWebflowCode(http.service, config, "code"))
    ).toBe("token");
    expect(http.requests[0]).toEqual({
      url: "https://api.webflow.com/oauth/access_token",
      method: "POST",
      form: {
        client_id: "client",
        client_secret: "webflow-secret",
        code: "code",
        grant_type: "authorization_code",
        redirect_uri: config.redirectUri,
      },
    });
    expect(
      await Effect.runPromise(webflowSites(http.service, "token"))
    ).toEqual([
      { id: "site-1", name: "Marketing", siteUrl: "https://www.example.com/" },
      { id: "site-2", name: "lab", siteUrl: "https://lab.webflow.io/" },
    ]);
    expect(http.requests[1]?.headers).toEqual({
      authorization: "Bearer token",
    });
  });

  it("requires an explicit mapping that covers the collection schema", () => {
    expect(
      mapWebflowFields(collection, {
        bodyField: "post-body",
        summaryField: "post-summary",
        imageField: "main-image",
      })
    ).toEqual({
      collectionId,
      collectionName: "Posts",
      collectionSlug: "posts",
      body: "post-body",
      summary: { slug: "post-summary", type: "PlainText" },
      image: "main-image",
    });
    expect(
      mapWebflowFields(collection, { bodyField: "post-summary" })
    ).toContain("rich text");
    expect(
      mapWebflowFields(collection, {
        bodyField: "post-body",
        imageField: "post-summary",
      })
    ).toContain("image");
    expect(
      mapWebflowFields(collection, {
        bodyField: "post-body",
        summaryField: "post-body",
      })
    ).toContain("different");
    expect(
      mapWebflowFields(
        {
          ...collection,
          fields: [
            ...collection.fields,
            { slug: "author", type: "Reference", required: true },
          ],
        },
        { bodyField: "post-body" }
      )
    ).toContain("author");
  });

  it("creates a staged draft item with mapped fields and refuses invalid files", async () => {
    const http = fakeCmsHttp(item(true));
    const receipt = await Effect.runPromise(
      makeWebflowDestination(http.service).publish(input())
    );
    expect(http.requests[0]).toEqual({
      url: `https://api.webflow.com/v2/collections/${collectionId}/items?skipInvalidFiles=false`,
      method: "POST",
      headers: { authorization: "Bearer webflow-secret-token" },
      json: {
        isArchived: false,
        isDraft: true,
        fieldData: {
          name: "Launch Notes: Día 1",
          slug: "launch-notes-dia-1",
          "post-body": "<p>Body</p>",
          "post-summary": "<p>A &lt;summary&gt;</p>",
          "main-image": { url: "https://cdn.example/cover.png", alt: "Cover" },
        },
      },
    });
    expect(receipt).toEqual({
      remoteId: itemId,
      remoteUrl: null,
      remoteLiveId: null,
      statusMatches: true,
    });
  });

  it("publishes live and updates by identity on the staged or live endpoint", async () => {
    const http = fakeCmsHttp(
      {
        ...item(false, "2026-12-09T00:00:00Z"),
        fieldData: { ...item(false).fieldData, slug: "custom" },
      },
      { items: [item(false, "2026-12-09T00:00:00Z")] },
      { items: [item(true)] }
    );
    const destination = makeWebflowDestination(http.service);
    const live = await Effect.runPromise(
      destination.publish(
        input({
          options: { provider: "webflow", status: "published", slug: "custom" },
        })
      )
    );
    expect(http.requests[0]?.url).toBe(
      `https://api.webflow.com/v2/collections/${collectionId}/items/live?skipInvalidFiles=false`
    );
    expect(http.requests[0]?.json).toMatchObject({
      isDraft: false,
      fieldData: { slug: "custom" },
    });
    expect(live).toEqual({
      remoteId: itemId,
      remoteUrl: "https://www.example.com/posts/custom",
      remoteLiveId: null,
      statusMatches: true,
    });
    await Effect.runPromise(
      destination.publish(
        input({
          operation: "update",
          remoteId: itemId,
          options: { provider: "webflow", status: "published" },
        })
      )
    );
    expect(http.requests[1]).toMatchObject({
      method: "PATCH",
      url: `https://api.webflow.com/v2/collections/${collectionId}/items/live?skipInvalidFiles=false`,
      json: { items: [{ id: itemId, isDraft: false }] },
    });
    await Effect.runPromise(
      destination.publish(input({ operation: "update", remoteId: itemId }))
    );
    expect(http.requests[2]).toMatchObject({
      method: "PATCH",
      url: `https://api.webflow.com/v2/collections/${collectionId}/items?skipInvalidFiles=false`,
      json: { items: [{ id: itemId, isDraft: true }] },
    });
  });

  it("treats ambiguous receipts and lost responses as unknown, and a draft state mismatch as visible", async () => {
    for (const reply of [{ items: [] }, { id: 1 }, unknownReply()]) {
      const result = await run(
        makeWebflowDestination(fakeCmsHttp(reply).service).publish(
          input({ operation: "update", remoteId: itemId })
        )
      );
      expect(result).toMatchObject({
        _tag: "Failure",
        failure: { outcome: "unknown" },
      });
      if (result._tag === "Failure") {
        expect(result.failure.message).not.toContain("webflow-secret-token");
      }
    }
    const mismatch = await Effect.runPromise(
      makeWebflowDestination(fakeCmsHttp(item(false)).service).publish(input())
    );
    expect(mismatch.statusMatches).toBe(false);
  });

  it("rejects code blocks and incomplete mapping before sending", async () => {
    const http = fakeCmsHttp();
    const destination = makeWebflowDestination(http.service);
    const options = { provider: "webflow" as const, status: "draft" as const };
    expect(
      destination.validate(
        {
          ...content,
          document: { version: 1, blocks: [{ type: "code", text: "x" }] },
        },
        options
      )
    ).toContain("code blocks");
    expect(
      await run(
        destination.publish(
          input({ connection: { ...connection, settings: {} } })
        )
      )
    ).toMatchObject({ _tag: "Failure", failure: { outcome: "rejected" } });
    expect(http.requests).toHaveLength(0);
    expect(destination.normalizeRemoteId(itemId.toUpperCase())).toBe(itemId);
    expect(destination.normalizeRemoteId("not-an-id")).toBeNull();
  });

  it("requires current live state on both publication and recovery", async () => {
    const live = item(false, "2026-12-09T00:00:00Z");
    for (const remote of [
      { ...live, isDraft: true },
      { ...live, isArchived: true },
      { ...live, isDraft: undefined },
      item(false),
    ]) {
      const destination = makeWebflowDestination(
        fakeCmsHttp(remote, remote).service
      );
      const request = input({
        options: { provider: "webflow", status: "published" },
      });
      expect(
        await Effect.runPromise(destination.publish(request))
      ).toMatchObject({ statusMatches: false });
      expect(
        await Effect.runPromise(
          destination.verify({ ...request, remoteId: itemId })
        )
      ).toMatchObject({ matches: false });
    }
  });

  it("verifies the staged or live item by name, visible body and state", async () => {
    const http = fakeCmsHttp(item(true), item(false, "2026-12-09T00:00:00Z"));
    const destination = makeWebflowDestination(http.service);
    const base = { connection, remoteId: itemId, content };
    expect(
      (
        await Effect.runPromise(
          destination.verify({
            ...base,
            options: { provider: "webflow", status: "draft" },
          })
        )
      ).matches
    ).toBe(true);
    expect(http.requests[0]?.url).toBe(
      `https://api.webflow.com/v2/collections/${collectionId}/items/${itemId}`
    );
    expect(
      await Effect.runPromise(
        destination.verify({
          ...base,
          options: { provider: "webflow", status: "published" },
        })
      )
    ).toEqual({
      matches: true,
      remoteUrl: "https://www.example.com/posts/launch-notes-dia-1",
      remoteLiveId: null,
    });
    expect(http.requests[1]?.url).toBe(
      `https://api.webflow.com/v2/collections/${collectionId}/items/${itemId}/live`
    );
  });
});

it("rejects changed mapped Webflow fields and inline media on writes and recovery", async () => {
  const original = item(true);
  for (const change of [
    { "post-body": '<p>Body<img src="https://wrong.example/x"></p>' },
    { name: "Wrong title" },
    { "post-summary": "<p>Other</p>" },
    { slug: "different" },
    { "main-image": { url: "https://wrong.example/x", alt: "Cover" } },
  ]) {
    const remote = {
      ...original,
      fieldData: { ...original.fieldData, ...change },
    };
    for (const operation of ["create", "update"] as const) {
      const http = fakeCmsHttp(
        operation === "create" ? remote : { items: [remote] }
      );
      const receipt = await Effect.runPromise(
        makeWebflowDestination(http.service).publish(
          input({ operation, remoteId: operation === "create" ? null : itemId })
        )
      );
      expect(receipt, JSON.stringify(change)).toMatchObject({
        remoteId: itemId,
        statusMatches: false,
      });
      expect(http.requests).toHaveLength(1);
    }
    const dest = makeWebflowDestination(fakeCmsHttp(remote).service);
    expect(
      (await Effect.runPromise(dest.verify({ ...input(), remoteId: itemId })))
        .matches,
      JSON.stringify(change)
    ).toBe(false);
  }
});
