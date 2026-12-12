import { generateKeyPairSync } from "node:crypto";
import { UnauthorizedError } from "@delulu/contracts";
import { ClerkTokenVerifier, RateLimiterService } from "@delulu/services";
import { Effect, Layer } from "effect";
import { afterAll, describe, expect, it } from "vitest";
import { buildWebHandler } from "../src/app";
import { makeBaseLayer } from "../src/base-layer";
import type { Env } from "../src/env";

const subjects = {
  owner: `channel_owner_${crypto.randomUUID()}`,
  stranger: `channel_stranger_${crypto.randomUUID()}`,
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
    ENCRYPTION_SECRET: "channel-http-test-secret",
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

describe("channel message HTTP contracts", () => {
  it("authenticates, deduplicates creation, exposes conflicts and validates destinations before contacting Telegram", async () => {
    const identity = (await (await call("/v1/me", "owner")).json()) as {
      personalWorkspace: { id: string };
    };
    const workspace = `/v1/workspaces/${identity.personalWorkspace.id}`;
    const path = `${workspace}/channel-messages`;
    expect((await call(path)).status).toBe(401);
    const content = {
      text: "**Hello** channel",
      format: "markdown",
      media: [],
    };
    const payload = { content, idempotencyKey: crypto.randomUUID() };
    const created = await call(path, "owner", "POST", payload);
    expect(created.status).toBe(200);
    const message = (await created.json()) as { id: string };
    expect(message).toMatchObject({ draftVersion: 1, content, deliveries: [] });
    expect(
      await (await call(path, "owner", "POST", payload)).json()
    ).toMatchObject({ id: message.id });
    expect((await call(`${path}/${message.id}`, "stranger")).status).toBe(403);
    const stale = await call(`${path}/${message.id}`, "owner", "PATCH", {
      expectedVersion: 2,
      content,
    });
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({
      error: {
        code: "ConflictError",
        details: { resource: "channel_message" },
      },
    });
    const unknownDestination = await call(
      `${path}/${message.id}/deliveries`,
      "owner",
      "POST",
      {
        expectedVersion: 1,
        destinationIds: ["missing"],
        options: {},
        idempotencyKey: crypto.randomUUID(),
      }
    );
    expect(unknownDestination.status).toBe(422);
    const connections = `${workspace}/channel-connections`;
    expect(await (await call(connections, "owner")).json()).toMatchObject({
      connections: [],
      destinations: [],
      available: true,
    });
    const malformed = await call(`${connections}/telegram`, "owner", "POST", {
      botToken: "not-a-token",
    });
    expect(malformed.status).toBe(400);
    const invalidHook = {
      webhookUrl: "https://untrusted.example/secret-value",
    };
    const discord = connections + "/discord";
    expect((await call(discord, "stranger", "POST", invalidHook)).status).toBe(
      403
    );
    const rejected = await call(discord, "owner", "POST", invalidHook);
    expect(rejected.status).toBe(422);
    expect(await rejected.text()).not.toContain("secret-value");
    const slack = connections + "/slack";
    const invalidToken = { botToken: "not-a-valid-bot-secret" };
    expect((await call(slack, "stranger", "POST", invalidToken)).status).toBe(
      403
    );
    const denied = await call(slack, "owner", "POST", invalidToken);
    expect(denied.status).toBe(422);
    expect(await denied.text()).not.toContain(invalidToken.botToken);
  });
});
