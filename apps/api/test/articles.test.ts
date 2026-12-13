import { generateKeyPairSync } from "node:crypto";
import { UnauthorizedError } from "@delulu/contracts";
import { ClerkTokenVerifier, RateLimiterService } from "@delulu/services";
import { Effect, Layer } from "effect";
import { afterAll, describe, expect, it } from "vitest";
import { buildWebHandler } from "../src/app";
import { makeBaseLayer } from "../src/base-layer";
import type { Env } from "../src/env";

const subjects = {
  owner: `article_owner_${crypto.randomUUID()}`,
  stranger: `article_stranger_${crypto.randomUUID()}`,
};
const clerk = Layer.succeed(
  ClerkTokenVerifier,
  ClerkTokenVerifier.of({
    verify: (token) =>
      token === "owner" || token === "stranger"
        ? Effect.succeed({ sub: subjects[token] })
        : Effect.fail(new UnauthorizedError({ message: "Invalid session" })),
  })
);
const base = makeBaseLayer(
  {
    DATABASE_URL:
      process.env.DATABASE_URL ??
      "postgres://delulu:delulu@localhost:5432/delulu",
    ENCRYPTION_SECRET: "article-http-test-secret",
    DELULU_DEPLOYMENT_MODE: "self_hosted",
    APP_BASE_URL: "https://app.example.com",
    AS_SIGNING_KEY: generateKeyPairSync("ec", { namedCurve: "P-256" })
      .privateKey.export({ type: "pkcs8", format: "pem" })
      .toString(),
  } as unknown as Env,
  {
    clerk,
    rateLimiter: RateLimiterService.inMemoryLayer({ sessionPerMinute: 100 }),
  }
);
const { handler, dispose } = buildWebHandler(base);
afterAll(() => dispose());
const call = (
  path: string,
  token?: string,
  method = "GET",
  payload?: unknown
) =>
  (handler as unknown as (request: Request) => Promise<Response>)(
    new Request(`http://api.test${path}`, {
      method,
      headers: {
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(payload ? { "content-type": "application/json" } : {}),
      },
      ...(payload ? { body: JSON.stringify(payload) } : {}),
    })
  );

describe("article HTTP contracts", () => {
  it("authenticates and exposes revision conflicts and scoped content through the wire contract", async () => {
    const me = await call("/v1/me", "owner");
    const identity = (await me.json()) as { personalWorkspace: { id: string } };
    const path = `/v1/workspaces/${identity.personalWorkspace.id}/articles`;
    expect((await call(path)).status).toBe(401);
    const content = {
      title: "Long form HTTP article",
      summary: "Summary",
      document: {
        version: 1,
        blocks: [
          {
            type: "paragraph",
            children: [{ type: "text", text: "An article body" }],
          },
        ],
      },
    };
    const payload = { content, idempotencyKey: crypto.randomUUID() };
    const createdResponse = await call(path, "owner", "POST", payload);
    expect(createdResponse.status).toBe(200);
    const article = (await createdResponse.json()) as {
      id: string;
      draftVersion: number;
    };
    expect(article).toMatchObject({
      draftVersion: 1,
      content,
      publications: [],
    });
    expect(
      await (await call(path, "owner", "POST", payload)).json()
    ).toMatchObject({ id: article.id });
    expect((await call(`${path}/${article.id}`, "stranger")).status).toBe(403);
    const saved = await call(`${path}/${article.id}`, "owner", "PATCH", {
      expectedVersion: 1,
      content: { ...content, title: "New draft" },
    });
    expect(saved.status).toBe(200);
    expect(await saved.json()).toMatchObject({
      draftVersion: 2,
      content: { title: "New draft" },
    });
    const stale = await call(`${path}/${article.id}`, "owner", "PATCH", {
      expectedVersion: 1,
      content,
    });
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({
      error: { code: "ConflictError", details: { resource: "article" } },
    });
    expect((await call(path + "?cursor=invalid", "owner")).status).toBe(422);
    const listed = await call(path, "owner");
    expect(await listed.json()).toMatchObject({
      data: [{ id: article.id, draftVersion: 2 }],
      nextCursor: null,
    });
  });

  it("reports connection availability and rejects unsafe endpoints before contacting a provider", async () => {
    const identity = (await (await call("/v1/me", "owner")).json()) as {
      personalWorkspace: { id: string };
    };
    const path = `/v1/workspaces/${identity.personalWorkspace.id}/cms-connections`;
    expect(await (await call(path, "owner")).json()).toMatchObject({
      data: [],
      wordpressComAvailable: false,
    });
    const unsafe = await call(`${path}/wordpress`, "owner", "POST", {
      name: "Private site",
      siteUrl: "https://127.0.0.1",
      username: "editor",
      applicationPassword: "test-password",
    });
    expect(unsafe.status).toBe(422);
    expect(await unsafe.json()).toMatchObject({
      error: { code: "ValidationError" },
    });
    const missing = await call(
      `${path}/wordpress-com/authorize`,
      "owner",
      "POST"
    );
    expect(missing.status).toBe(422);
    expect(await missing.json()).toMatchObject({
      error: { code: "ValidationError" },
    });
  });

  it("exposes the Shopify, Wix and Webflow destination contract and keeps unconfigured providers unavailable", async () => {
    const identity = (await (await call("/v1/me", "owner")).json()) as {
      personalWorkspace: { id: string };
    };
    const path = `/v1/workspaces/${identity.personalWorkspace.id}/cms-connections`;
    expect(await (await call(path, "owner")).json()).toMatchObject({
      providers: { shopify: false, wix: false, webflow: false },
    });
    for (const provider of ["shopify", "wix", "webflow"]) {
      const start = await call(
        `${path}/authorize/${provider}`,
        "owner",
        "POST",
        {
          shop: "store",
        }
      );
      expect(start.status).toBe(422);
      expect(await start.json()).toMatchObject({
        error: { code: "ValidationError" },
      });
      expect(
        (await call(`${path}/authorize/${provider}`, undefined, "POST", {}))
          .status
      ).toBe(401);
    }
    expect(
      (await call(`${path}/authorize/medium`, "owner", "POST", {})).status
    ).toBe(400);
    const missing = await call(`${path}/unknown/destination`, "owner", "PUT", {
      provider: "wix",
      memberId: "2e1d64d0-1111-4b2c-8f7c-6a6b0c9d0e11",
    });
    expect(missing.status).toBe(404);
    expect(
      (
        await call(`${path}/unknown/destination`, "owner", "PUT", {
          provider: "webflow",
          collectionId: "c1",
        })
      ).status
    ).toBe(400);
  });
});
