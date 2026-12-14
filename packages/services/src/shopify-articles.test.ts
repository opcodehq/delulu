import { createHmac } from "node:crypto";
import { Effect } from "effect";
import { describe, expect, it } from "vitest";
import { fakeCmsHttp, run, unknownReply } from "../test/support/fake-cms-http";
import type { DestinationPublishInput } from "./article-destination";
import {
  exchangeShopifyCode,
  makeShopifyDestination,
  refreshShopifyToken,
  shopifyApiVersion,
  shopifyAuthorizeUrl,
  shopifyNeedsRefresh,
  verifyShopifyCallback,
} from "./shopify-articles";

const config = {
  clientId: "client",
  clientSecret: "app-secret",
  redirectUri: "https://app.example.com/articles/shopify-callback",
};
const credential = {
  accessToken: "shpat_secret_access",
  refreshToken: "shprt_secret_refresh",
  expiresAt: 10_000_000,
  refreshExpiresAt: 99_000_000,
};
const connection = {
  provider: "shopify" as const,
  siteUrl: "https://shop.example.com",
  siteId: "store.myshopify.com",
  settings: {
    blogId: "gid://shopify/Blog/7",
    blogTitle: "News",
    authorName: "Editorial",
  },
  credential: JSON.stringify(credential),
};
const content = {
  title: "Launch notes",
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
const article = (isPublished: boolean) => ({
  id: "gid://shopify/Article/42",
  title: "Launch notes",
  body: "<p>Body</p>\n",
  summary: "<p>A &lt;summary&gt;</p>",
  tags: ["launch", "news"],
  image: content.featuredImage,
  isPublished,
  handle: "launch-notes",
  blog: { id: "gid://shopify/Blog/7", handle: "news" },
  author: { name: "Editorial" },
});
const publishInput = (
  overrides: Partial<DestinationPublishInput> = {}
): DestinationPublishInput => ({
  connection,
  operation: "create",
  remoteId: null,
  remoteLiveId: null,
  options: {
    provider: "shopify",
    status: "published",
    handle: "launch-notes",
    tags: ["news", "launch"],
  },
  content,
  beforeWrite: Effect.void,
  checkpoint: () => Effect.void,
  ...overrides,
});

describe("Shopify article client", () => {
  it.each([
    "create",
    "update",
  ] as const)("stops %s if access changed before the write", async (operation) => {
    const http = fakeCmsHttp();
    const result = await run(
      makeShopifyDestination(http.service).publish(
        publishInput({
          operation,
          remoteId: operation === "update" ? article(true).id : null,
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

  it("builds the install URL on the shop host and verifies the signed callback", async () => {
    const url = new URL(
      shopifyAuthorizeUrl(config, "store.myshopify.com", "s1")
    );
    expect(url.origin).toBe("https://store.myshopify.com");
    expect(url.pathname).toBe("/admin/oauth/authorize");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: "client",
      scope: "write_content",
      redirect_uri: config.redirectUri,
      state: "s1",
    });
    const params = new URLSearchParams({
      code: "abc",
      host: "YWRtaW4uc2hvcGlmeS5jb20vc3RvcmUvc3RvcmU",
      shop: "store.myshopify.com",
      state: "s1",
      timestamp: "1700000000",
    });
    const message = [...params.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, value]) => `${key}=${value}`)
      .join("&");
    params.set(
      "hmac",
      createHmac("sha256", "app-secret").update(message).digest("hex")
    );
    expect(await verifyShopifyCallback("app-secret", params)).toBe(true);
    expect(await verifyShopifyCallback("other-secret", params)).toBe(false);
    params.set("shop", "evil.myshopify.com");
    expect(await verifyShopifyCallback("app-secret", params)).toBe(false);
    expect(
      await verifyShopifyCallback("app-secret", new URLSearchParams("code=1"))
    ).toBe(false);
  });

  it("exchanges a code for an expiring offline token and checks the granted content scope", async () => {
    const http = fakeCmsHttp(
      {
        access_token: "shpat_new",
        scope: "write_content",
        expires_in: 3600,
        refresh_token: "shprt_new",
        refresh_token_expires_in: 7_776_000,
      },
      { access_token: "shpat_limited", scope: "read_products" }
    );
    const granted = await Effect.runPromise(
      exchangeShopifyCode(
        http.service,
        config,
        "store.myshopify.com",
        "c",
        1000
      )
    );
    expect(http.requests[0]).toEqual({
      url: "https://store.myshopify.com/admin/oauth/access_token",
      method: "POST",
      form: {
        client_id: "client",
        client_secret: "app-secret",
        code: "c",
        expiring: "1",
      },
    });
    expect(granted).toEqual({
      canPublish: true,
      credential: {
        accessToken: "shpat_new",
        refreshToken: "shprt_new",
        expiresAt: 3_601_000,
        refreshExpiresAt: 7_776_001_000,
      },
    });
    const limited = await Effect.runPromise(
      exchangeShopifyCode(http.service, config, "store.myshopify.com", "c", 0)
    );
    expect(limited.canPublish).toBe(false);
    expect(limited.credential.expiresAt).toBeNull();
  });

  it("refreshes before expiry and requires reconnection when the refresh token is gone", async () => {
    expect(shopifyNeedsRefresh(credential, credential.expiresAt - 60_000)).toBe(
      true
    );
    expect(shopifyNeedsRefresh(credential, 0)).toBe(false);
    expect(
      shopifyNeedsRefresh({ ...credential, expiresAt: null }, Number.MAX_VALUE)
    ).toBe(false);
    const http = fakeCmsHttp({
      access_token: "shpat_rotated",
      scope: "write_content",
      expires_in: 3600,
      refresh_token: "shprt_rotated",
    });
    const rotated = await Effect.runPromise(
      refreshShopifyToken(
        http.service,
        config,
        "store.myshopify.com",
        credential,
        0
      )
    );
    expect(http.requests[0]?.form).toMatchObject({
      grant_type: "refresh_token",
      refresh_token: "shprt_secret_refresh",
    });
    expect(rotated.refreshToken).toBe("shprt_rotated");
    const expired = await run(
      refreshShopifyToken(
        fakeCmsHttp().service,
        config,
        "store.myshopify.com",
        { ...credential, refreshToken: null },
        0
      )
    );
    expect(expired).toMatchObject({
      _tag: "Failure",
      failure: { outcome: "rejected" },
    });
  });

  it("creates an article with the pinned API version and every mapped field", async () => {
    const http = fakeCmsHttp({
      data: { articleCreate: { article: article(true), userErrors: [] } },
    });
    const receipt = await Effect.runPromise(
      makeShopifyDestination(http.service).publish(publishInput())
    );
    const request = http.requests[0]!;
    expect(request.url).toBe(
      `https://store.myshopify.com/admin/api/${shopifyApiVersion}/graphql.json`
    );
    expect(shopifyApiVersion).toBe("2026-10");
    expect(request.headers).toEqual({
      "x-shopify-access-token": "shpat_secret_access",
    });
    const body = request.json as {
      query: string;
      variables: { article: Record<string, unknown> };
    };
    expect(body.query).toContain("articleCreate(article: $article)");
    expect(body.query).toContain("summary tags image { url altText }");
    expect(body.variables.article).toEqual({
      blogId: "gid://shopify/Blog/7",
      title: "Launch notes",
      body: "<p>Body</p>",
      summary: "<p>A &lt;summary&gt;</p>",
      author: { name: "Editorial" },
      isPublished: true,
      handle: "launch-notes",
      tags: ["news", "launch"],
      image: { url: "https://cdn.example/cover.png", altText: "Cover" },
    });
    expect(receipt).toEqual({
      remoteId: "gid://shopify/Article/42",
      remoteUrl: "https://shop.example.com/blogs/news/launch-notes",
      remoteLiveId: null,
      statusMatches: true,
    });
  });

  it("updates by identity, honours a per-article author and reports a status mismatch", async () => {
    const http = fakeCmsHttp({
      data: { articleUpdate: { article: article(true), userErrors: [] } },
    });
    const receipt = await Effect.runPromise(
      makeShopifyDestination(http.service).publish(
        publishInput({
          operation: "update",
          remoteId: "gid://shopify/Article/42",
          options: { provider: "shopify", status: "draft", authorName: "Ada" },
        })
      )
    );
    const body = http.requests[0]!.json as {
      query: string;
      variables: { id: string; article: Record<string, unknown> };
    };
    expect(body.query).toContain("articleUpdate(id: $id, article: $article)");
    expect(body.variables.id).toBe("gid://shopify/Article/42");
    expect(body.variables.article).not.toHaveProperty("blogId");
    expect(body.variables.article).toMatchObject({
      author: { name: "Ada" },
      isPublished: false,
    });
    expect(receipt.statusMatches).toBe(false);
  });

  it("classifies user errors and unexecuted operations as rejected, partial or lost responses as unknown", async () => {
    const cases: [unknown, "rejected" | "unknown", string?][] = [
      [
        {
          data: {
            articleCreate: {
              article: null,
              userErrors: [{ message: "Handle has already been taken" }],
            },
          },
        },
        "rejected",
        "Handle has already been taken",
      ],
      [
        { errors: [{ message: "x", extensions: { code: "THROTTLED" } }] },
        "rejected",
        "rate limit",
      ],
      [{ errors: [{ message: "Field 'x' doesn't exist" }] }, "rejected"],
      [
        {
          data: { articleCreate: null },
          errors: [{ message: "Internal error" }],
        },
        "unknown",
      ],
      [
        { data: { articleCreate: { article: null, userErrors: [] } } },
        "unknown",
      ],
      [{ unexpected: true }, "unknown"],
      [unknownReply(), "unknown"],
    ];
    for (const [reply, outcome, detail] of cases) {
      const result = await run(
        makeShopifyDestination(fakeCmsHttp(reply).service).publish(
          publishInput()
        )
      );
      expect(result._tag).toBe("Failure");
      if (result._tag === "Failure") {
        expect(result.failure.outcome).toBe(outcome);
        expect(result.failure.message).not.toContain("shpat_secret_access");
        if (detail) {
          expect(result.failure.message).toContain(detail);
        }
      }
    }
  });

  it("refuses incomplete setup and foreign options before any request", async () => {
    const http = fakeCmsHttp();
    const destination = makeShopifyDestination(http.service);
    expect(
      await run(
        destination.publish(
          publishInput({ connection: { ...connection, settings: {} } })
        )
      )
    ).toMatchObject({ _tag: "Failure", failure: { outcome: "rejected" } });
    expect(
      await run(
        destination.publish(
          publishInput({ options: { provider: "wix", status: "draft" } })
        )
      )
    ).toMatchObject({ _tag: "Failure", failure: { outcome: "rejected" } });
    expect(http.requests).toHaveLength(0);
  });

  it("rejects receipts from another blog and malformed article IDs", async () => {
    for (const remote of [
      {
        ...article(true),
        blog: { id: "gid://shopify/Blog/8", handle: "news" },
      },
      { ...article(true), id: "42" },
    ]) {
      const http = fakeCmsHttp(
        { data: { articleCreate: { article: remote, userErrors: [] } } },
        { data: { article: remote } }
      );
      const destination = makeShopifyDestination(http.service);
      expect(await run(destination.publish(publishInput()))).toMatchObject({
        _tag: "Failure",
        failure: { outcome: "unknown" },
      });
      expect(
        await Effect.runPromise(
          destination.verify({
            ...publishInput(),
            remoteId: article(true).id,
          })
        )
      ).toMatchObject({ matches: false });
    }
  });

  it("verifies a remote article by identity, visible text and visibility", async () => {
    const remote = { ...article(true), body: "<p>\n  Body\n</p>" };
    const http = fakeCmsHttp(
      { data: { article: remote } },
      { data: { article: { ...remote, title: "Other" } } },
      { data: { article: null } }
    );
    const destination = makeShopifyDestination(http.service);
    const input = {
      connection,
      remoteId: "gid://shopify/Article/42",
      options: { provider: "shopify" as const, status: "published" as const },
      content,
    };
    expect(await Effect.runPromise(destination.verify(input))).toEqual({
      matches: true,
      remoteUrl: "https://shop.example.com/blogs/news/launch-notes",
      remoteLiveId: null,
    });
    expect((await Effect.runPromise(destination.verify(input))).matches).toBe(
      false
    );
    expect((await Effect.runPromise(destination.verify(input))).matches).toBe(
      false
    );
    expect(
      (http.requests[0]!.json as { variables: unknown }).variables
    ).toEqual({ id: "gid://shopify/Article/42" });
    expect(destination.normalizeRemoteId("42")).toBe(
      "gid://shopify/Article/42"
    );
    expect(destination.normalizeRemoteId("gid://shopify/Article/42")).toBe(
      "gid://shopify/Article/42"
    );
    expect(
      destination.normalizeRemoteId("gid://shopify/Product/42")
    ).toBeNull();
    expect(
      destination.validate(
        { ...content, title: "x".repeat(256) },
        input.options
      )
    ).toContain("255");
  });
});

it("requires the selected Shopify fields and markup even when visible text matches", async () => {
  const original = article(true);
  const input = { ...publishInput(), remoteId: original.id };
  for (const change of [
    { title: "Wrong title" },
    { body: '<p><a href="https://wrong.example">Body</a></p>' },
    { body: "<p>Bo dy</p>" },
    { summary: null },
    { author: { name: "Other" } },
    { tags: ["news"] },
    { handle: "other" },
    { image: { ...original.image, altText: "Other" } },
    { image: null },
  ]) {
    const remote = { ...original, ...change };
    for (const operation of ["create", "update"] as const) {
      const key = operation === "create" ? "articleCreate" : "articleUpdate";
      const http = fakeCmsHttp({
        data: { [key]: { article: remote, userErrors: [] } },
      });
      const receipt = await Effect.runPromise(
        makeShopifyDestination(http.service).publish(
          publishInput({
            operation,
            remoteId: operation === "create" ? null : original.id,
          })
        )
      );
      expect(receipt, JSON.stringify(change)).toMatchObject({
        remoteId: original.id,
        statusMatches: false,
      });
      expect(http.requests).toHaveLength(1);
    }
    const dest = makeShopifyDestination(
      fakeCmsHttp({ data: { article: remote } }).service
    );
    expect(
      (await Effect.runPromise(dest.verify(input))).matches,
      JSON.stringify(change)
    ).toBe(false);
  }
  const dest = makeShopifyDestination(
    fakeCmsHttp({ data: { article: original } }).service
  );
  expect((await Effect.runPromise(dest.verify(input))).matches).toBe(true);
});
