import { generateKeyPairSync } from "node:crypto";
import { UnauthorizedError } from "@delulu/contracts";
import { ClerkTokenVerifier, RateLimiterService } from "@delulu/services";
import { Effect, Layer } from "effect";
import { afterAll, describe, expect, it } from "vitest";
import { buildWebHandler } from "../src/app";
import { makeBaseLayer } from "../src/base-layer";
import type { Env } from "../src/env";

const subjects = {
  owner: `brand_http_owner_${crypto.randomUUID()}`,
  other: `brand_http_other_${crypto.randomUUID()}`,
};
const clerk = Layer.succeed(
  ClerkTokenVerifier,
  ClerkTokenVerifier.of({
    verify: (token) =>
      token === "owner" || token === "other"
        ? Effect.succeed({ sub: subjects[token] })
        : Effect.fail(new UnauthorizedError({ message: "Invalid session" })),
  })
);
const base = makeBaseLayer(
  {
    DATABASE_URL:
      process.env.DATABASE_URL ??
      "postgres://delulu:delulu@localhost:5432/delulu",
    ENCRYPTION_SECRET: "brand-integration-secret",
    APP_BASE_URL: "http://localhost:3000",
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
const call = (
  path: string,
  token?: string,
  method = "GET",
  body?: unknown,
  headers?: Record<string, string>
) =>
  (handler as unknown as (request: Request) => Promise<Response>)(
    new Request(`http://api.test${path}`, {
      method,
      headers: {
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(body ? { "content-type": "application/json" } : {}),
        ...headers,
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    })
  );
afterAll(() => dispose());

describe("public brand transport and private workspace boundary", () => {
  it("serves approved public fields without trusting caller hosts and revokes immediately", async () => {
    const created = await call("/v1/agencies/", "owner", "POST", {
      name: "Public HTTP Studio",
    });
    expect(created.status).toBe(200);
    const agency = (await created.json()) as {
      id: string;
      brand: { id: string; publicSlug: string };
    };
    const publicPath = `/v1/brands/${agency.brand.publicSlug}`;
    const unpublished = await call(publicPath);
    expect(unpublished.status).toBe(404);
    expect(unpublished.headers.get("cache-control")).toBe("no-store");
    const brandPath = `/v1/agencies/${agency.id}/brand`;
    expect(
      (
        await call(brandPath, "other", "PATCH", {
          expectedRevision: 1,
          displayName: "Intruder",
          accentColor: "#123456",
          published: true,
        })
      ).status
    ).toBe(403);
    const saved = await call(brandPath, "owner", "PATCH", {
      expectedRevision: 1,
      displayName: "Approved Studio",
      accentColor: "#123456",
      published: true,
      logoUrl: "https://assets.example.com/logo.png",
      privacyUrl: "https://legal.example.com/privacy",
    });
    expect(saved.status).toBe(200);
    const publicResponse = await call(publicPath, undefined, "GET", undefined, {
      "x-forwarded-host": "another-brand.example.com",
      origin: "https://untrusted.example.com",
    });
    expect(publicResponse.status).toBe(200);
    expect(publicResponse.headers.get("cache-control")).toBe("no-store");
    expect(publicResponse.headers.get("access-control-allow-origin")).not.toBe(
      "https://untrusted.example.com"
    );
    const presentation = await publicResponse.json();
    expect(presentation).toMatchObject({
      id: agency.brand.id,
      displayName: "Approved Studio",
      privacyUrl: "https://legal.example.com/privacy",
    });
    expect(Object.keys(presentation).sort()).toEqual([
      "accentColor",
      "darkLogoUrl",
      "displayName",
      "id",
      "logoUrl",
      "privacyUrl",
      "publicSlug",
      "revision",
      "supportUrl",
      "termsUrl",
    ]);
    expect(
      (
        await call(brandPath, "owner", "PATCH", {
          expectedRevision: 2,
          displayName: "Approved Studio",
          accentColor: "#123456",
          published: false,
        })
      ).status
    ).toBe(200);
    expect((await call(publicPath)).status).toBe(404);
  });
  it("requires a live authenticated workspace member even when the public brand is known", async () => {
    const me = await call("/v1/me", "owner");
    const profile = (await me.json()) as { personalWorkspace: { id: string } };
    const path = `/v1/workspaces/${profile.personalWorkspace.id}/brand`;
    expect((await call(path)).status).toBe(401);
    expect((await call(path, "other")).status).toBe(403);
    const own = await call(path, "owner");
    expect(own.status).toBe(200);
    expect(await own.json()).toBeNull();
  });
});
