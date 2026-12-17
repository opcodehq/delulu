import { generateKeyPairSync } from "node:crypto";
import { UnauthorizedError } from "@delulu/contracts";
import { JobId, MediaId, makeId } from "@delulu/core";
import {
  ChannelMessageService,
  ClerkTokenVerifier,
  IdentityService,
  RateLimiterService,
} from "@delulu/services";
import { Effect, Layer } from "effect";
import { SqlClient } from "effect/sql";
import { afterAll, describe, expect, it } from "vitest";
import { buildWebHandler } from "../src/app";
import { makeBaseLayer } from "../src/base-layer";
import type { Env } from "../src/env";
import { executeJob } from "../src/execute-job";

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
    JOBS: {
      idFromName: (key: string) => key,
      get: () => ({ fetch: async () => new Response(null, { status: 204 }) }),
    },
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
    expect(await (await call(path, "owner")).json()).toMatchObject({
      data: [{ id: message.id }],
      nextCursor: null,
    });
    expect((await call(path + "?cursor=invalid", "owner")).status).toBe(422);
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
it("keeps the current channel draft and recoverable deliveries but releases superseded media", async () => {
  const f = await Effect.runPromise(
    Effect.gen(function* () {
      const user = yield* (yield* IdentityService).resolve({
        sub: crypto.randomUUID(),
      });
      const workspaceId = user.personalWorkspace!.id;
      const auth = {
        userId: user.user.id,
        credential: "session" as const,
        scopes: "full" as const,
      };
      const sql = yield* SqlClient.SqlClient;
      const mediaId = makeId(MediaId);
      yield* sql`INSERT INTO media(id,workspace_id,bucket_key,url,media_type,mime_type,size_bytes,status) VALUES(${mediaId},${workspaceId},${mediaId},'https://assets.example.test/image.png','image','image/png',64,'ready')`;
      const service = yield* ChannelMessageService;
      const message = yield* service.create(auth, workspaceId, {
        content: {
          format: "plain_text",
          text: "photo",
          media: [{ id: mediaId }],
        },
        idempotencyKey: crypto.randomUUID(),
      });
      return { workspaceId, auth, mediaId, message };
    }).pipe(Effect.provide(base))
  );
  const reclaim = () =>
    executeJob(
      {
        id: makeId(JobId),
        workspaceId: f.workspaceId,
        payload: { _tag: "ReclaimMedia", mediaId: f.mediaId },
        runAt: Date.now(),
        maxAttempts: 5,
      },
      base
    );
  expect(await reclaim()).toBeGreaterThan(0);
  const id = crypto.randomUUID();
  await Effect.runPromise(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* (yield* ChannelMessageService).save(
        f.auth,
        f.workspaceId,
        f.message.id,
        {
          expectedVersion: 1,
          content: { format: "plain_text", text: "replaced", media: [] },
        }
      );
      yield* sql`INSERT INTO channel_connections(id,workspace_id,provider,account_id,name,encrypted_credentials,created_by_user_id) VALUES(${id},${f.workspaceId},'telegram','1','test','unused',${f.auth.userId})`;
      yield* sql`INSERT INTO channel_destinations(id,workspace_id,connection_id,kind,remote_chat_id,title,can_edit) VALUES(${id},${f.workspaceId},${id},'channel','1','test',true)`;
      yield* sql`INSERT INTO channel_message_deliveries(id,workspace_id,message_id,destination_id,revision_id,operation,options,idempotency_key,request_fingerprint,scheduled_at,created_by_user_id) VALUES(${id},${f.workspaceId},${f.message.id},${id},${f.message.draftRevisionId},'send','{}','test','test',now(),${f.auth.userId})`;
    }).pipe(Effect.provide(base))
  );
  for (const status of [
    "queued",
    "running",
    "unknown",
    "failed",
    "cancelled",
  ]) {
    await Effect.runPromise(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`UPDATE channel_message_deliveries SET status=${status} WHERE id=${id}`;
      }).pipe(Effect.provide(base))
    );
    const result = await reclaim();
    if (status === "cancelled") {
      expect(result).toBeNull();
    } else {
      expect(result).toBeGreaterThan(0);
    }
  }
});
