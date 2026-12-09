import { generateKeyPairSync } from "node:crypto";
import { UnauthorizedError } from "@delulu/contracts";
import { ClerkTokenVerifier, RateLimiterService } from "@delulu/services";
import { Effect, Layer } from "effect";
import { afterAll, describe, expect, it } from "vitest";
import { buildWebHandler } from "../src/app";
import { makeBaseLayer } from "../src/base-layer";
import type { Env } from "../src/env";

const subjects = {
  owner: `agency_http_owner_${crypto.randomUUID()}`,
  other: `agency_http_other_${crypto.randomUUID()}`,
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
    ENCRYPTION_SECRET: "agency-integration-secret",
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
const call = (path: string, token?: string, method = "GET", body?: unknown) =>
  (handler as unknown as (request: Request) => Promise<Response>)(
    new Request(`http://api.test${path}`, {
      method,
      headers: {
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(body ? { "content-type": "application/json" } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    })
  );
afterAll(() => dispose());

describe("agency HTTP persistence and authority", () => {
  it("authenticates, creates idempotently, isolates brands and exposes CAS conflicts on the wire", async () => {
    expect((await call("/v1/agencies/")).status).toBe(401);
    const idempotencyKey = crypto.randomUUID();
    const created = await call("/v1/agencies/", "owner", "POST", {
      name: "HTTP Studio",
      idempotencyKey,
    });
    expect(created.status).toBe(200);
    const agency = (await created.json()) as {
      id: string;
      brand: { revision: number };
    };
    expect(agency.brand.revision).toBe(1);
    const accountPath = `/v1/agencies/${agency.id}/billing-account`;
    const account = await call(accountPath, "owner");
    expect(account.status).toBe(200);
    expect(await account.json()).toMatchObject({
      kind: "agency",
      status: "unfunded",
      agencyId: agency.id,
      ownerUserId: null,
      role: "owner",
    });
    expect((await call(accountPath, "other")).status).toBe(403);
    const personalAccount = await call(
      "/v1/billing-accounts/personal",
      "owner"
    );
    expect(personalAccount.status).toBe(200);
    expect(await personalAccount.json()).toMatchObject({
      kind: "personal",
      agencyId: null,
      role: "owner",
    });
    const retry = await call("/v1/agencies/", "owner", "POST", {
      name: "HTTP Studio",
      idempotencyKey,
    });
    expect(((await retry.json()) as { id: string }).id).toBe(agency.id);
    const outsiders = await call("/v1/agencies/", "other");
    expect(await outsiders.json()).toEqual({ data: [] });
    const path = `/v1/agencies/${agency.id}/brand`;
    expect((await call(path, "other")).status).toBe(403);
    const denied = await call(path, "other", "PATCH", {
      expectedRevision: 1,
      displayName: "Intruder",
      accentColor: "#112233",
    });
    expect(denied.status).toBe(403);
    const payload = {
      expectedRevision: 1,
      displayName: "Saved HTTP Brand",
      accentColor: "#123456",
    };
    const patched = await call(path, "owner", "PATCH", payload);
    expect(patched.status).toBe(200);
    expect(await patched.json()).toMatchObject({
      agencyId: agency.id,
      displayName: "Saved HTTP Brand",
      accentColor: "#123456",
      revision: 2,
    });
    const conflict = await call(path, "owner", "PATCH", payload);
    expect(conflict.status).toBe(409);
    expect(await conflict.json()).toMatchObject({
      error: { code: "ConflictError", details: { resource: "brand" } },
    });
    expect(await (await call(path, "owner")).json()).toMatchObject({
      displayName: "Saved HTTP Brand",
      revision: 2,
    });
    const invalid = await call(path, "owner", "PATCH", {
      ...payload,
      expectedRevision: 2,
      accentColor: "url(unsafe)",
    });
    expect(invalid.status).toBe(400);
  });
});
