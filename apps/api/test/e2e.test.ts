import { readFile } from "node:fs/promises";
import { UnauthorizedError } from "@delulu/contracts";
import {
  ConnectionId,
  MemberId,
  makeId,
  makeTokenCipher,
  PostGroupId,
  PostId,
  PostRevisionId,
  WorkspaceId,
} from "@delulu/core";
import { makePostgresTypes } from "@delulu/db/postgres-types";
import {
  SORTED_TEST_PRODUCT_ID,
  TEST_PRODUCT_IDS,
} from "@delulu/payments/product-ids";
import {
  ClerkAdminService,
  ClerkTokenVerifier,
  ConnectionsService,
  deriveChallengeS256,
  type JobIntent,
  RateLimiterService,
} from "@delulu/services";
import { PgClient } from "@effect/sql-pg";
import { Effect, String as EffectString, Layer, Redacted } from "effect";
import { SqlClient } from "effect/sql";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { publishTarget } from "../../../packages/worker/publish-target";
import { buildWebHandler } from "../src/app";
import { makeBaseLayer } from "../src/base-layer";
import { installedPostClient, runConsumer, withCliHome } from "./installed-sdk";
import { verifyPythonAccess } from "./python-sdk";
import { threadsInsightsFixture } from "./sdk-threads";
import { deliveryFixture } from "./workspace-webhook-fixture";

const ISSUER = "http://localhost:8787";
const DEV_SUB = `clerk_e2e_${crypto.randomUUID()}`;
const API_KEY_PREFIX = /^dsk_/;
const DEVICE_USER_CODE = /^[A-Z0-9]{4}-[A-Z0-9]{4}$/;
const WEBHOOK_SECRET_BYTES = new TextEncoder().encode("e2e-webhook-secret");
const WEBHOOK_SECRET = `whsec_${btoa(
  String.fromCharCode(...WEBHOOK_SECRET_BYTES)
)}`;
const DATABASE_URL =
  process.env.DATABASE_URL ?? "postgres://delulu:delulu@localhost:5432/delulu";
const TestPg = PgClient.layer({
  types: makePostgresTypes(),
  url: Redacted.make(DATABASE_URL),
  transformQueryNames: EffectString.camelToSnake,
  transformResultNames: EffectString.snakeToCamel,
  transformJson: true,
});
let base: ReturnType<typeof makeBaseLayer>;
const toPem = (der: ArrayBuffer): string => {
  const bytes = new Uint8Array(der);
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  const b64 =
    btoa(binary)
      .match(/.{1,64}/g)
      ?.join("\n") ?? "";
  return `-----BEGIN PRIVATE KEY-----\n${b64}\n-----END PRIVATE KEY-----`;
};

let handler: (request: Request) => Promise<Response>;
let personalWorkspaceId = "";
const postWebhookWorkspace = makeId(WorkspaceId);
const webhookWorkspace = makeId(WorkspaceId);
const preparedJobs: JobIntent[] = [];

beforeAll(async () => {
  const keyPair = await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["sign", "verify"]
  );
  const pkcs8 = await crypto.subtle.exportKey("pkcs8", keyPair.privateKey);

  // Stub Clerk verifier: "dev-token" → a fixed subject; everything else 401.
  const Clerk = Layer.succeed(
    ClerkTokenVerifier,
    ClerkTokenVerifier.of({
      verify: (token) => {
        if (token === "dev-token") {
          return Effect.succeed({ sub: DEV_SUB });
        }
        if (token.startsWith("test-token:")) {
          return Effect.succeed({ sub: token.slice("test-token:".length) });
        }
        return Effect.fail(new UnauthorizedError({ message: "bad token" }));
      },
    })
  );
  const Limiter = RateLimiterService.inMemoryLayer({ sessionPerMinute: 20 });
  const ClerkAdmin = Layer.succeed(
    ClerkAdminService,
    ClerkAdminService.of({
      invite: () => Effect.succeed({ id: "invitation_test" }),
      updateMembership: () => Effect.void,
      removeMembership: () => Effect.void,
      updateUserPublicMetadata: () => Effect.void,
    })
  );
  base = makeBaseLayer(
    {
      DATABASE_URL,
      DELULU_WEBHOOK_WORKSPACES: postWebhookWorkspace,
      DELULU_ANALYTICS_WEBHOOK_WORKSPACES: webhookWorkspace,
      DELULU_WEBHOOK_SVIX_TOKEN: "test.eu.fixture",
      JOBS: {
        idFromName: (key) => key,
        get: () => ({
          fetch: async (request) => {
            preparedJobs.push((await request.json()) as JobIntent);
            return new Response(null, { status: 204 });
          },
        }),
      },
      AS_ISSUER: ISSUER,
      API_RESOURCE: ISSUER,
      APP_BASE_URL: "http://localhost:3000",
      AS_SIGNING_KEY: toPem(pkcs8),
      AS_SIGNING_KID: "e2e-kid",
      ENCRYPTION_SECRET: "e2e-encryption-secret",
      CONNECTION_STATE_SECRET: "e2e-connection-state-secret",
      META_APP_SECRET: "e2e-meta-secret",
      META_VERIFY_TOKEN: "e2e-meta-verify",
      CLERK_WEBHOOK_SECRET: WEBHOOK_SECRET,
      DODO_WEBHOOK_SECRET: WEBHOOK_SECRET,
      R2_ACCOUNT_ID: "integration-account",
      R2_ACCESS_KEY_ID: "integration-access-key",
      R2_SECRET_ACCESS_KEY: "integration-signing-secret",
    },
    { clerk: Clerk, clerkAdmin: ClerkAdmin, rateLimiter: Limiter }
  );

  handler = buildWebHandler(base, {
    allowedOrigins: ["http://localhost:3000"],
  }).handler as (request: Request) => Promise<Response>;
});

const get = (path: string, token?: string) =>
  handler(
    new Request(`${ISSUER}${path}`, {
      headers: token ? { authorization: `Bearer ${token}` } : {},
    })
  );

const postForm = (path: string, form: Record<string, string>, token?: string) =>
  handler(
    new Request(`${ISSUER}${path}`, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: new URLSearchParams(form).toString(),
    })
  );

const postJson = (path: string, body: unknown, token?: string) =>
  handler(
    new Request(`${ISSUER}${path}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(body),
    })
  );

const patchJson = (path: string, body: unknown, token?: string) =>
  handler(
    new Request(`${ISSUER}${path}`, {
      method: "PATCH",
      headers: {
        "content-type": "application/json",
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(body),
    })
  );

const seedPublishingConnection = (
  workspaceId: string,
  profile = "profile_" + crypto.randomUUID(),
  access = "opaque"
) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const connectionId = makeId(ConnectionId);
      yield* sql`INSERT INTO connections
        (id, workspace_id, platform, profile_id, access_token, cipher_version)
        VALUES (${connectionId}, ${workspaceId},
          'THREADS', ${profile}, ${access}, 'v1')`;
      return connectionId;
    }).pipe(Effect.provide(TestPg))
  );

const webhookSignature = async (
  id: string,
  timestamp: string,
  rawBody: string
) => {
  const key = await crypto.subtle.importKey(
    "raw",
    WEBHOOK_SECRET_BYTES,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const signature = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(`${id}.${timestamp}.${rawBody}`)
  );
  return btoa(String.fromCharCode(...new Uint8Array(signature)));
};

const postClerkWebhook = async (
  id: string,
  body: unknown,
  signatureOverride?: string
) => {
  const rawBody = JSON.stringify(body);
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature =
    signatureOverride ?? (await webhookSignature(id, timestamp, rawBody));
  return handler(
    new Request(`${ISSUER}/webhooks/clerk`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "svix-id": id,
        "svix-timestamp": timestamp,
        "svix-signature": `v1,${signature}`,
      },
      body: rawBody,
    })
  );
};

const postDodoWebhook = async (id: string, body: unknown) => {
  const rawBody = JSON.stringify(body);
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = await webhookSignature(id, timestamp, rawBody);
  return handler(
    new Request(`${ISSUER}/webhooks/dodo`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "webhook-id": id,
        "webhook-timestamp": timestamp,
        "webhook-signature": `v1,${signature}`,
      },
      body: rawBody,
    })
  );
};

describe("apps/api worker (e2e over toWebHandler)", () => {
  it("DELETE disconnects an account with post history and returns decodable success", async () => {
    const token = `test-token:disconnect_${crypto.randomUUID()}`;
    const current = await get("/v1/me", token);
    expect(current.status).toBe(200);
    const owner = (await current.json()) as {
      personalWorkspace: { id: string };
    };
    const workspaceId = owner.personalWorkspace.id;
    const connectionId = `connection_${crypto.randomUUID()}`;
    const postId = `post_${crypto.randomUUID()}`;
    await Effect.runPromise(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const members = yield* sql<{
          id: string;
        }>`SELECT id FROM workspace_members
          WHERE workspace_id = ${workspaceId}`;
        yield* sql`INSERT INTO connections (id, workspace_id, platform, profile_id, access_token)
          VALUES (${connectionId}, ${workspaceId}, 'INSTAGRAM', ${crypto.randomUUID()}, 'opaque')`;
        yield* sql`INSERT INTO posts (id, workspace_id, status, content, created_by_member_id, source)
          VALUES (${postId}, ${workspaceId}, 'published',
            '{"groups":[{"id":"group","isDefault":true,"segments":[{"text":"Published post","media":[]}]}]}', ${members[0].id}, 'app')`;
        yield* sql`INSERT INTO post_targets (id, post_id, connection_id, group_id, status, settings)
          VALUES (${crypto.randomUUID()}, ${postId}, ${connectionId}, 'group', 'published',
            '{"platform":"INSTAGRAM","values":{"shareToFeed":true,"shareToStory":false,"trialReels":false,"graduationStrategy":"MANUAL"}}')`;
      }).pipe(Effect.provide(TestPg))
    );
    for (let attempt = 0; attempt < 2; attempt++) {
      const response = await handler(
        new Request(
          `${ISSUER}/v1/workspaces/${workspaceId}/connections/${connectionId}`,
          { method: "DELETE", headers: { authorization: `Bearer ${token}` } }
        )
      );
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ deleted: true });
    }
    const listed = await get(
      `/v1/workspaces/${workspaceId}/connections`,
      token
    );
    expect(listed.status).toBe(200);
    expect(await listed.json()).toMatchObject({ data: [], total: 0 });
    const post = await get(
      `/v1/workspaces/${workspaceId}/posts/${postId}`,
      token
    );
    expect(post.status).toBe(200);
    expect(await post.json()).toMatchObject({
      id: postId,
      targets: [{ connectionId }],
    });
  });

  it("allows browser preflight only from the configured app origin", async () => {
    const allowed = await handler(
      new Request(`${ISSUER}/v1/me`, {
        method: "OPTIONS",
        headers: {
          origin: "http://localhost:3000",
          "access-control-request-method": "GET",
          "access-control-request-headers": "authorization",
        },
      })
    );
    expect(allowed.status).toBe(204);
    expect(allowed.headers.get("access-control-allow-origin")).toBe(
      "http://localhost:3000"
    );

    const rejected = await handler(
      new Request(`${ISSUER}/v1/me`, {
        method: "OPTIONS",
        headers: {
          origin: "https://untrusted.invalid",
          "access-control-request-method": "GET",
        },
      })
    );
    expect(rejected.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("GET /health returns ok with a DB probe", async () => {
    const res = await get("/health");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { status: string };
    expect(body.status).toBe("ok");
  });

  it("GET /v1/instance reports public hosted capabilities without auth", async () => {
    const res = await get("/v1/instance");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      deploymentMode: "hosted",
      billingEnabled: true,
      registrationEnabled: true,
      agentComputerEnabled: false,
      workspaceFilesEnabled: true,
      version: "development",
    });
  });

  it("verifies webhook challenges and rejects invalid signatures", async () => {
    const challenge = await get(
      "/webhooks/meta?hub.mode=subscribe&hub.verify_token=e2e-meta-verify&hub.challenge=verified"
    );
    expect(challenge.status).toBe(200);
    expect(await challenge.text()).toBe("verified");

    const invalid = await postClerkWebhook(
      `webhook_invalid_${crypto.randomUUID()}`,
      {
        type: "user.created",
        data: { id: `invalid_${crypto.randomUUID()}` },
      },
      "invalid"
    );
    expect(invalid.status).toBe(400);
  });

  it("applies a valid webhook exactly once even if a reordered replay arrives", async () => {
    const id = `webhook_replay_${crypto.randomUUID()}`;
    const externalId = `clerk_webhook_${crypto.randomUUID()}`;
    const first = await postClerkWebhook(id, {
      type: "user.created",
      data: {
        id: externalId,
        first_name: "Webhook",
        last_name: "User",
        email_addresses: [{ email_address: `${externalId}@example.com` }],
      },
    });
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ accepted: true, duplicate: false });

    const replay = await postClerkWebhook(id, {
      type: "user.updated",
      data: { id: externalId, first_name: "Reordered" },
    });
    expect(replay.status).toBe(200);
    expect(await replay.json()).toEqual({ accepted: true, duplicate: true });
  });

  it("normalizes provider subscription webhooks and rejects duplicate delivery", async () => {
    const externalId = `billing_webhook_${crypto.randomUUID()}`;
    const email = `${externalId}@example.com`;
    const identity = await postClerkWebhook(`identity_${crypto.randomUUID()}`, {
      type: "user.created",
      data: {
        id: externalId,
        first_name: "Billing",
        last_name: "Owner",
        email_addresses: [{ email_address: email }],
      },
    });
    expect(identity.status).toBe(200);

    const webhookId = `billing_${crypto.randomUUID()}`;
    const payload = {
      type: "subscription.active",
      data: {
        payload_type: "Subscription",
        subscription_id: `sub_${crypto.randomUUID()}`,
        product_id: "pdt_mPTd8gsQS8YUISdStWURf",
        status: "active",
        previous_billing_date: "2026-07-01T00:00:00Z",
        next_billing_date: "2026-08-01T00:00:00Z",
        addons: [],
        customer: {
          customer_id: `customer_${crypto.randomUUID()}`,
          email,
        },
        metadata: {},
      },
    };
    const first = await postDodoWebhook(webhookId, payload);
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ accepted: true, duplicate: false });

    const replay = await postDodoWebhook(webhookId, payload);
    expect(replay.status).toBe(200);
    expect(await replay.json()).toEqual({ accepted: true, duplicate: true });
  });

  it("acknowledges unrelated signed payment-provider event families", async () => {
    const response = await postDodoWebhook(`refund_${crypto.randomUUID()}`, {
      type: "refund.succeeded",
      data: { payload_type: "Refund", refund_id: "refund_ignored" },
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      accepted: true,
      duplicate: false,
    });
  });

  it("GET /v1/me JIT-provisions and returns the user + personal workspace", async () => {
    const res = await get("/v1/me", "dev-token");
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      user: { externalId: string };
      personalWorkspace: { id: string; name: string } | null;
    };
    expect(body.user.externalId).toBe(DEV_SUB);
    expect(body.personalWorkspace?.name).toBe("Personal");
    personalWorkspaceId = body.personalWorkspace?.id ?? "";
  });

  it("GET /v1/me/workspaces lists the personal workspace with the owner role", async () => {
    const res = await get("/v1/me/workspaces", "dev-token");
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      data: Array<{ role: string; isPersonal: boolean }>;
      total: number;
    };
    expect(body.total).toBeGreaterThanOrEqual(1);
    expect(body.data[0].role).toBe("owner");
    expect(body.data[0].isPersonal).toBe(true);
  });

  it("repairs a missing personal-workspace membership during session authentication", async () => {
    const sub = `clerk_repair_${crypto.randomUUID()}`;
    const token = `test-token:${sub}`;
    const current = await get("/v1/me", token);
    expect(current.status).toBe(200);
    const currentBody = (await current.json()) as {
      personalWorkspace: { id: string } | null;
    };
    const workspaceId = currentBody.personalWorkspace?.id ?? "";
    expect(workspaceId).toBeTruthy();

    await Effect.runPromise(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`DELETE FROM workspace_members
          WHERE workspace_id = ${workspaceId}`;
      }).pipe(Effect.provide(TestPg))
    );

    const res = await get("/v1/me/workspaces", token);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      data: Array<{ workspaceId: string; role: string }>;
    };
    expect(body.data).toContainEqual(
      expect.objectContaining({
        workspaceId,
        role: "owner",
      })
    );
  });

  it("adds an organization creator as an owner when its Clerk webhook arrives", async () => {
    const sub = `clerk_org_creator_${crypto.randomUUID()}`;
    const token = `test-token:${sub}`;
    const current = await get("/v1/me", token);
    expect(current.status).toBe(200);
    const clerkOrganizationId = `org_${crypto.randomUUID()}`;
    const created = await postClerkWebhook(`org_${crypto.randomUUID()}`, {
      type: "organization.created",
      data: {
        id: clerkOrganizationId,
        name: "Creator workspace",
        slug: `creator-${crypto.randomUUID()}`,
        created_by: sub,
      },
    });
    expect(created.status).toBe(200);

    const res = await get("/v1/me/workspaces", token);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      data: Array<{ name: string; role: string }>;
    };
    expect(body.data).toContainEqual(
      expect.objectContaining({
        name: "Creator workspace",
        role: "owner",
      })
    );
  });

  it("repairs ownership before moving an account from an older personal workspace", async () => {
    const sub = `clerk_transfer_${crypto.randomUUID()}`;
    const token = `test-token:${sub}`;
    const current = await get("/v1/me", token);
    expect(current.status).toBe(200);
    const currentBody = (await current.json()) as {
      personalWorkspace: { id: string } | null;
    };
    const destinationWorkspaceId = currentBody.personalWorkspace?.id ?? "";
    expect(destinationWorkspaceId).toBeTruthy();

    const sourceWorkspaceId = `workspace_${crypto.randomUUID()}`;
    const connectionId = `connection_${crypto.randomUUID()}`;
    await Effect.runPromise(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const users = yield* sql<{
          id: string;
        }>`SELECT id FROM users WHERE external_id = ${sub}`;
        const userId = users[0]?.id ?? "";
        expect(userId).toBeTruthy();
        yield* sql`INSERT INTO workspaces
          (id, name, billing_owner_user_id, is_personal)
          VALUES (${sourceWorkspaceId}, 'Older personal workspace', ${userId}, true)`;
        yield* sql`INSERT INTO connections
          (id, workspace_id, platform, profile_id, access_token, cipher_version)
          VALUES (
            ${connectionId},
            ${sourceWorkspaceId},
            'THREADS',
            ${`profile_${crypto.randomUUID()}`},
            'opaque',
            'v1'
          )`;
      }).pipe(Effect.provide(TestPg))
    );

    const moved = await postJson(
      `/v1/workspaces/${destinationWorkspaceId}/connections/${connectionId}/transfer`,
      { sourceWorkspaceId },
      token
    );
    expect(moved.status).toBe(200);
    expect(await moved.json()).toEqual({ confirmed: true });
  });

  it("repairs ownership before moving an account from an older organization workspace", async () => {
    const sub = `clerk_org_transfer_${crypto.randomUUID()}`;
    const token = `test-token:${sub}`;
    const current = await get("/v1/me", token);
    expect(current.status).toBe(200);
    const currentBody = (await current.json()) as {
      personalWorkspace: { id: string } | null;
    };
    const destinationWorkspaceId = currentBody.personalWorkspace?.id ?? "";
    expect(destinationWorkspaceId).toBeTruthy();

    const sourceWorkspaceId = `workspace_${crypto.randomUUID()}`;
    const connectionId = `connection_${crypto.randomUUID()}`;
    await Effect.runPromise(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const users = yield* sql<{
          id: string;
        }>`SELECT id FROM users WHERE external_id = ${sub}`;
        const userId = users[0]?.id ?? "";
        expect(userId).toBeTruthy();
        yield* sql`INSERT INTO workspaces
          (id, name, billing_owner_user_id, is_personal)
          VALUES (${sourceWorkspaceId}, 'Older organization workspace', ${userId}, false)`;
        yield* sql`INSERT INTO connections
          (id, workspace_id, platform, profile_id, access_token, cipher_version)
          VALUES (
            ${connectionId},
            ${sourceWorkspaceId},
            'THREADS',
            ${`profile_${crypto.randomUUID()}`},
            'opaque',
            'v1'
          )`;
      }).pipe(Effect.provide(TestPg))
    );

    const moved = await postJson(
      `/v1/workspaces/${destinationWorkspaceId}/connections/${connectionId}/transfer`,
      { sourceWorkspaceId },
      token
    );
    expect(moved.status).toBe(200);
    expect(await moved.json()).toEqual({ confirmed: true });
  });

  const transferStates = [false, true];
  it.each(transferStates)("transfer revoked=%s", async (disconnected) => {
    const sourceSub = `clerk_source_${crypto.randomUUID()}`;
    const destinationSub = `clerk_destination_${crypto.randomUUID()}`;
    const sourceToken = `test-token:${sourceSub}`;
    const destinationToken = `test-token:${destinationSub}`;
    const sourceResponse = await get("/v1/me", sourceToken);
    const destinationResponse = await get("/v1/me", destinationToken);
    expect(sourceResponse.status).toBe(200);
    expect(destinationResponse.status).toBe(200);
    const source = (await sourceResponse.json()) as {
      personalWorkspace: { id: string } | null;
    };
    const destination = (await destinationResponse.json()) as {
      user: { id: string };
      personalWorkspace: { id: string } | null;
    };
    const sourceWorkspaceId = source.personalWorkspace?.id ?? "";
    const destinationWorkspaceId = destination.personalWorkspace?.id ?? "";
    const profileId = crypto.randomUUID();
    const connectionId = `connection_${crypto.randomUUID()}`;
    expect(sourceWorkspaceId).toBeTruthy();
    expect(destinationWorkspaceId).toBeTruthy();

    await Effect.runPromise(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`INSERT INTO connections
          (id, workspace_id, platform, profile_id, access_token, cipher_version)
          VALUES (
            ${connectionId},
            ${sourceWorkspaceId},
            'INSTAGRAM',
            ${profileId},
            'opaque',
            'v1'
          )`;
      }).pipe(Effect.provide(TestPg))
    );
    const transferToken = await Effect.runPromise(
      Effect.gen(function* () {
        const connections = yield* ConnectionsService;
        const result = yield* connections.upsertFromOAuth(
          destinationWorkspaceId as WorkspaceId,
          { socialType: "INSTAGRAM", profileId, accessToken: "new-credential" },
          `u:${destination.user.id}`
        );
        if (result.status !== "transfer_required" || !result.transferToken) {
          throw new Error("Missing staged credentials");
        }
        return result.transferToken;
      }).pipe(Effect.provide(base))
    );

    if (disconnected) {
      const removed = await handler(
        new Request(
          `${ISSUER}/v1/workspaces/${sourceWorkspaceId}/connections/${connectionId}`,
          {
            method: "DELETE",
            headers: { authorization: `Bearer ${sourceToken}` },
          }
        )
      );
      expect(removed.status).toBe(200);
    }
    const moved = await postJson(
      `/v1/workspaces/${destinationWorkspaceId}/connections/${connectionId}/transfer`,
      { transferToken },
      destinationToken
    );
    const movedBody = await moved.json();
    expect(moved.status, JSON.stringify(movedBody)).toBe(
      disconnected ? 409 : 200
    );
    if (disconnected) {
      expect(movedBody).toMatchObject({ error: { code: "ConflictError" } });
      const listed = await get(
        `/v1/workspaces/${destinationWorkspaceId}/connections`,
        destinationToken
      );
      expect(await listed.json()).toMatchObject({ data: [], total: 0 });
    } else {
      expect(movedBody).toEqual({ confirmed: true });
    }
  });

  it("GET /v1/workspaces/:id/billing/subscription treats a missing subscription as unpaid", async () => {
    const res = await get(
      `/v1/workspaces/${personalWorkspaceId}/billing/subscription`,
      "dev-token"
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toBeNull();
  });

  it("GET /v1/workspaces/:id/billing/usage returns zero usage without a subscription", async () => {
    const res = await get(
      `/v1/workspaces/${personalWorkspaceId}/billing/usage`,
      "dev-token"
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      billingOwnerUserId: expect.any(String),
      usage: {
        socialAccounts: 0,
        monthlyPosts: 0,
        mediaStorageBytes: 0,
        apiRequestsPerMonth: 0,
        dmsSent: 0,
        dmsSkipped: 0,
        transcriptionsUsed: 0,
      },
    });
  });

  it("lists posts when a stored target has incomplete legacy platform settings", async () => {
    const token = `test-token:clerk_legacy_settings_${crypto.randomUUID()}`;
    const current = await get("/v1/me", token);
    expect(current.status).toBe(200);
    const currentBody = (await current.json()) as {
      personalWorkspace: { id: string } | null;
    };
    const workspaceId = currentBody.personalWorkspace?.id ?? "";
    expect(workspaceId).toBeTruthy();
    const postId = `post_${crypto.randomUUID()}`;
    const groupId = `post_group_${crypto.randomUUID()}`;
    const targetId = `post_target_${crypto.randomUUID()}`;
    const connectionId = `connection_${crypto.randomUUID()}`;

    await Effect.runPromise(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const members = yield* sql<{ id: string }>`SELECT id
          FROM workspace_members
          WHERE workspace_id = ${workspaceId} AND role = 'owner'
          LIMIT 1`;
        const memberId = members[0]?.id;
        expect(memberId).toBeTruthy();
        yield* sql`INSERT INTO connections
          (id, workspace_id, platform, profile_id, access_token, cipher_version)
          VALUES (${connectionId}, ${workspaceId}, 'LINKEDIN',
            ${`profile_${crypto.randomUUID()}`}, 'opaque', 'v1')`;
        yield* sql`INSERT INTO posts
          (id, workspace_id, status, content, created_by_member_id, source)
          VALUES (${postId}, ${workspaceId}, 'published',
            ${JSON.stringify({
              groups: [
                {
                  id: groupId,
                  isDefault: true,
                  segments: [{ text: "Published post", media: [] }],
                },
              ],
            })}::jsonb,
            ${memberId ?? ""}, 'api')`;
        yield* sql`INSERT INTO post_targets
          (id, post_id, connection_id, group_id, settings, status)
          VALUES (${targetId}, ${postId}, ${connectionId}, ${groupId},
            ${JSON.stringify({ platform: "LINKEDIN", values: {} })}::jsonb,
            'published')`;
      }).pipe(Effect.provide(TestPg))
    );

    const response = await get(`/v1/workspaces/${workspaceId}/posts`, token);
    const body = await response.json();
    expect(response.status, JSON.stringify(body)).toBe(200);
    expect(body).toMatchObject({
      data: [
        expect.objectContaining({
          id: postId,
          targets: [
            expect.objectContaining({
              id: targetId,
              settings: {
                platform: "LINKEDIN",
                values: { visibility: "PUBLIC" },
              },
            }),
          ],
        }),
      ],
    });
  });

  it("GET /v1/me/overview returns the command-center aggregates", async () => {
    const res = await get(
      `/v1/me/overview/${personalWorkspaceId}`,
      "dev-token"
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      workspace: {
        id: personalWorkspaceId,
        name: "Personal",
        role: "owner",
      },
      setup: {
        onboardingComplete: false,
        outstandingAction: "connect_account",
      },
      accounts: { total: 0, expiringSoon: 0 },
      publishing: { totalPosts: 0, drafts: 0, failed: 0 },
      reviews: { pending: 0 },
    });
  });

  it("rejects completion before the required activation steps", async () => {
    const complete = await postJson(
      `/v1/me/setup/${personalWorkspaceId}/complete`,
      {},
      "dev-token"
    );
    expect(complete.status).toBe(409);

    const setup = await get(`/v1/me/setup/${personalWorkspaceId}`, "dev-token");
    expect(setup.status).toBe(200);
    expect(await setup.json()).toMatchObject({
      onboardingComplete: false,
      subscription: {
        plan: "free",
        status: "inactive",
        paid: false,
      },
    });
  });

  it("requests Instagram automation access only when selected", async () => {
    const token = `test-token:ig_${crypto.randomUUID()}`;
    const memberships = await get("/v1/me/workspaces", token);
    const { data } = (await memberships.json()) as {
      data: { workspaceId: string }[];
    };
    const workspaceId = data[0].workspaceId;
    const automationMint = await postJson(
      `/v1/workspaces/${workspaceId}/connections/connect/instagram`,
      { includeAutomations: true },
      token
    );
    expect(automationMint.status).toBe(200);
    const automationBody = (await automationMint.json()) as { url: string };
    expect(
      new URL(automationBody.url).searchParams.get("scope")?.split(",")
    ).toEqual(
      expect.arrayContaining([
        "instagram_business_manage_comments",
        "instagram_business_manage_messages",
      ])
    );
  });
  it("serves the M2 workspace admin, API-key, media, and connection-mint contracts", async () => {
    const memberships = await get("/v1/me/workspaces", "dev-token");
    const membershipBody = (await memberships.json()) as {
      data: Array<{ workspaceId: string }>;
    };
    const workspaceId = membershipBody.data[0]?.workspaceId;
    expect(workspaceId).toBeTruthy();

    const workspace = await get(`/v1/workspaces/${workspaceId}`, "dev-token");
    expect(workspace.status).toBe(200);

    // Account connection is an onboarding prerequisite and must be available
    // before payment is complete.
    const mint = await postJson(
      `/v1/workspaces/${workspaceId}/connections/connect/instagram`,
      {},
      "dev-token"
    );
    expect(mint.status).toBe(200);
    const mintBody = (await mint.json()) as { url: string };
    expect(mintBody.url).toContain("state=");
    expect(new URL(mintBody.url).searchParams.get("scope")?.split(",")).toEqual(
      ["instagram_business_basic", "instagram_business_content_publish"]
    );
    expect(
      (
        await patchJson(
          `/v1/me/setup/${workspaceId}`,
          { goal: "publish" },
          "dev-token"
        )
      ).status
    ).toBe(200);
    await seedPublishingConnection(workspaceId!);
    expect(
      (
        await patchJson(
          `/v1/me/setup/${workspaceId}`,
          { optionalSteps: { ready: "completed" } },
          "dev-token"
        )
      ).status
    ).toBe(200);

    const current = await get("/v1/me", "dev-token");
    const currentBody = (await current.json()) as { user: { id: string } };
    const paid = await postDodoWebhook(`paid_${crypto.randomUUID()}`, {
      type: "subscription.active",
      data: {
        payload_type: "Subscription",
        subscription_id: `sub_${crypto.randomUUID()}`,
        product_id: "pdt_mPTd8gsQS8YUISdStWURf",
        status: "active",
        previous_billing_date: "2026-07-01T00:00:00Z",
        next_billing_date: "2026-08-01T00:00:00Z",
        addons: [],
        customer: {
          customer_id: `customer_${crypto.randomUUID()}`,
        },
        metadata: { billing_owner_user_id: currentBody.user.id },
      },
    });
    expect(paid.status).toBe(200);
    const complete = await postJson(
      `/v1/me/setup/${workspaceId}/complete`,
      {},
      "dev-token"
    );
    expect(complete.status).toBe(200);
    expect(await complete.json()).toEqual({ completed: true });

    const setupAfterPayment = await get(
      `/v1/me/setup/${workspaceId}`,
      "dev-token"
    );
    expect(setupAfterPayment.status).toBe(200);
    expect(await setupAfterPayment.json()).toMatchObject({
      onboardingComplete: true,
      subscription: { paid: true },
    });

    const key = await postJson(
      `/v1/workspaces/${workspaceId}/api-keys`,
      { name: "e2e", role: "owner", scopes: ["posts:read"] },
      "dev-token"
    );
    expect(key.status).toBe(200);
    const keyBody = (await key.json()) as { token: string };
    expect(keyBody.token).toMatch(API_KEY_PREFIX);

    const upload = await postJson(
      `/v1/workspaces/${workspaceId}/media/uploads`,
      [{ filename: "photo.png", contentType: "image/png", sizeBytes: 64 }],
      "dev-token"
    );
    expect(upload.status).toBe(200);
    const uploadBody = (await upload.json()) as Array<{
      mediaId: string;
      uploadUrl: string;
    }>;
    expect(uploadBody[0]?.uploadUrl).toContain("X-Amz-Signature");
    const media = await get(
      `/v1/workspaces/${workspaceId}/media/${uploadBody[0]?.mediaId}`,
      "dev-token"
    );
    expect(media.status).toBe(200);
  });

  it("keeps the base plan when an add-on subscription webhook arrives", async () => {
    const current = await get("/v1/me", "dev-token");
    const currentBody = (await current.json()) as { user: { id: string } };
    const customerId = `customer_${crypto.randomUUID()}`;
    const base = {
      payload_type: "Subscription",
      status: "active",
      previous_billing_date: "2026-07-01T00:00:00Z",
      next_billing_date: "2026-08-01T00:00:00Z",
      addons: [],
      customer: { customer_id: customerId },
      metadata: { billing_owner_user_id: currentBody.user.id },
    };

    const plan = await postDodoWebhook(`plan_${crypto.randomUUID()}`, {
      type: "subscription.active",
      data: {
        ...base,
        subscription_id: `sub_plan_${crypto.randomUUID()}`,
        product_id: TEST_PRODUCT_IDS.VIBE.monthly,
      },
    });
    expect(plan.status).toBe(200);

    const addon = await postDodoWebhook(`addon_${crypto.randomUUID()}`, {
      type: "subscription.active",
      created_at: "2026-07-03T00:00:00Z",
      data: {
        ...base,
        subscription_id: `sub_addon_${crypto.randomUUID()}`,
        product_id: SORTED_TEST_PRODUCT_ID,
      },
    });
    expect(addon.status).toBe(200);

    const renewal = await postDodoWebhook(`renewal_${crypto.randomUUID()}`, {
      type: "subscription.renewed",
      data: {
        ...base,
        subscription_id: `sub_plan_${crypto.randomUUID()}`,
        product_id: TEST_PRODUCT_IDS.VIBE.monthly,
        previous_billing_date: "2026-08-01T00:00:00Z",
        next_billing_date: "2026-09-01T00:00:00Z",
      },
    });
    expect(renewal.status).toBe(200);

    const unknown = await postDodoWebhook(`unknown_${crypto.randomUUID()}`, {
      type: "subscription.active",
      data: {
        ...base,
        subscription_id: `sub_unknown_${crypto.randomUUID()}`,
        product_id: `pdt_unknown_${crypto.randomUUID()}`,
      },
    });
    expect(unknown.status).toBe(200);

    const staleAddon = await postDodoWebhook(
      `stale_addon_${crypto.randomUUID()}`,
      {
        type: "subscription.cancelled",
        created_at: "2026-07-02T00:00:00Z",
        data: {
          ...base,
          status: "cancelled",
          subscription_id: `sub_addon_${crypto.randomUUID()}`,
          product_id: SORTED_TEST_PRODUCT_ID,
        },
      }
    );
    expect(staleAddon.status).toBe(200);

    const subscription = await get(
      `/v1/workspaces/${personalWorkspaceId}/billing/subscription`,
      "dev-token"
    );
    expect(subscription.status).toBe(200);
    expect(await subscription.json()).toMatchObject({
      plan: "VIBE",
      status: "active",
      addons: { sorted: { status: "active" } },
    });
  });

  it("rejects a garbage bearer with a 401 error envelope", async () => {
    const res = await get("/v1/me", "not-a-real-token");
    expect(res.status).toBe(401);
    const body = (await res.json()) as { error: { code: string } };
    expect(body.error.code).toBe("UnauthorizedError");
  });

  it("serves public Bluesky metadata using only the configured API origin", async () => {
    vi.stubEnv("BLUESKY_API_ORIGIN", "https://api.example.com");
    try {
      const result = await get("/oauth/bluesky-client.json");
      expect(result.status).toBe(200);
      expect(await result.json()).toMatchObject({
        client_id: "https://api.example.com/oauth/bluesky-client.json",
        redirect_uris: [
          "https://api.example.com/v1/connections/callback/bluesky",
        ],
        dpop_bound_access_tokens: true,
        token_endpoint_auth_method: "none",
      });
      const invalid = await get(
        "/v1/connections/callback/bluesky?code=code&state=unknown&iss=https://bsky.social"
      );
      expect(invalid.headers.get("location")).toBe(
        "http://localhost:3000/connection-result?error=invalid_state"
      );
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("keeps social OAuth callbacks public but rejects unsigned state", async () => {
    const res = await get(
      "/v1/connections/callback/instagram?code=fake&state=unsigned"
    );
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe(
      "http://localhost:3000/connection-result?error=invalid_state"
    );
  });

  it("enforces the flat session rate limit (429)", async () => {
    // Fresh user so the counter is isolated from other tests.
    const statuses: number[] = [];
    for (let i = 0; i < 25; i++) {
      const res = await get("/v1/me", "dev-token");
      statuses.push(res.status);
    }
    expect(statuses).toContain(429);
  });

  it("serves RFC 8414 metadata and JWKS", async () => {
    const meta = await get("/.well-known/oauth-authorization-server");
    expect(meta.status).toBe(200);
    const metaBody = (await meta.json()) as {
      token_endpoint: string;
      device_authorization_endpoint: string;
      agent_auth: { skill: string };
    };
    expect(metaBody.token_endpoint).toBe(`${ISSUER}/oauth/token`);
    expect(metaBody.device_authorization_endpoint).toBe(
      `${ISSUER}/oauth/device/authorize`
    );
    expect(metaBody.agent_auth.skill).toBe("http://localhost:3000/auth.md");

    const jwks = await get("/.well-known/jwks.json");
    const jwksBody = (await jwks.json()) as { keys: Array<{ alg: string }> };
    expect(jwksBody.keys[0].alg).toBe("ES256");
  });

  it("runs device authorization from pending approval to a single-use token", async () => {
    expect(personalWorkspaceId).toBeTruthy();
    const workspaceId = personalWorkspaceId;
    const start = await postForm("/oauth/device/authorize", {
      client_id: "delulu-cli",
      scope: "posts:read accounts:read",
      resource: ISSUER,
      workspace_id: workspaceId,
    });
    expect(start.status).toBe(200);
    const device = (await start.json()) as {
      device_code: string;
      user_code: string;
      verification_uri: string;
      verification_uri_complete: string;
      interval: number;
    };
    expect(device.user_code).toMatch(DEVICE_USER_CODE);
    expect(device.verification_uri).toBe("http://localhost:3000/oauth/device");
    expect(device.verification_uri_complete).toContain(
      encodeURIComponent(device.user_code)
    );
    expect(
      new URL(device.verification_uri_complete).searchParams.get("workspace_id")
    ).toBe(workspaceId);

    const pending = await postForm("/oauth/token", {
      grant_type: "urn:ietf:params:oauth:grant-type:device_code",
      device_code: device.device_code,
      client_id: "delulu-cli",
    });
    expect(pending.status).toBe(400);
    expect((await pending.json()) as { error: string }).toMatchObject({
      error: "authorization_pending",
    });

    const tooFast = await postForm("/oauth/token", {
      grant_type: "urn:ietf:params:oauth:grant-type:device_code",
      device_code: device.device_code,
      client_id: "delulu-cli",
    });
    expect(tooFast.status).toBe(400);
    expect((await tooFast.json()) as { error: string }).toMatchObject({
      error: "slow_down",
    });

    const transaction = await get(
      `/oauth/device/transaction?user_code=${encodeURIComponent(device.user_code)}`,
      "dev-token"
    );
    expect(transaction.status).toBe(200);
    expect(await transaction.json()).toMatchObject({
      clientId: "delulu-cli",
      scopes: ["posts:read", "accounts:read"],
      resource: ISSUER,
    });

    const escalatedApproval = await postJson(
      "/oauth/device/approve",
      {
        user_code: device.user_code,
        scope: "posts:write",
        workspace_id: workspaceId,
      },
      "dev-token"
    );
    expect(escalatedApproval.status).toBe(400);
    expect(await escalatedApproval.json()).toMatchObject({
      error: "invalid_request",
    });

    const approve = await postJson(
      "/oauth/device/approve",
      {
        user_code: device.user_code,
        scope: "accounts:read",
        workspace_id: workspaceId,
      },
      "dev-token"
    );
    expect(approve.status).toBe(200);

    const token = await postForm("/oauth/token", {
      grant_type: "urn:ietf:params:oauth:grant-type:device_code",
      device_code: device.device_code,
      client_id: "delulu-cli",
    });
    expect(token.status).toBe(200);
    const tokenBody = (await token.json()) as { access_token: string };
    expect(tokenBody).toHaveProperty("access_token");

    const introspection = await postForm("/oauth/introspect", {
      token: tokenBody.access_token,
    });
    expect(await introspection.json()).toMatchObject({
      active: true,
      scopes: ["accounts:read"],
      aud: ISSUER,
      workspaceId,
    });

    const revoked = await postForm("/oauth/revoke", {
      token: tokenBody.access_token,
    });
    expect(revoked.status).toBe(200);
    expect(
      await (
        await postForm("/oauth/introspect", { token: tokenBody.access_token })
      ).json()
    ).toEqual({ active: false });
    expect((await get("/v1/me", tokenBody.access_token)).status).toBe(401);

    const replay = await postForm("/oauth/token", {
      grant_type: "urn:ietf:params:oauth:grant-type:device_code",
      device_code: device.device_code,
      client_id: "delulu-cli",
    });
    expect(replay.status).toBe(400);
    expect((await replay.json()) as { error: string }).toMatchObject({
      error: "expired_token",
    });
  });

  it("invalidates API access and introspection for both generations after refresh reuse", async () => {
    const verifier = "e2e-verifier-abcdefghijklmnopqrstuvwxyz";
    const challenge = await deriveChallengeS256(verifier);
    const redirectUri = "http://127.0.0.1:5555/callback";

    const finalizeRes = await postJson(
      "/oauth/authorize/finalize",
      {
        client_id: "delulu-cli",
        redirect_uri: redirectUri,
        scope: "posts:read",
        code_challenge: challenge,
        code_challenge_method: "S256",
        resource: ISSUER,
        state: "xyz",
      },
      `test-token:oauth_${crypto.randomUUID()}`
    );
    expect(finalizeRes.status).toBe(200);
    const { redirect_to } = (await finalizeRes.json()) as {
      redirect_to: string;
    };
    const code = new URL(redirect_to).searchParams.get("code");
    expect(code).toBeTruthy();

    const tokenRes = await postForm("/oauth/token", {
      grant_type: "authorization_code",
      code: code ?? "",
      client_id: "delulu-cli",
      redirect_uri: redirectUri,
      code_verifier: verifier,
    });
    expect(tokenRes.status).toBe(200);
    const tokens = (await tokenRes.json()) as {
      access_token: string;
      refresh_token: string;
    };
    expect(tokens.access_token).toBeTruthy();

    const meRes = await get("/v1/me", tokens.access_token);
    expect(meRes.status).toBe(200);

    const refreshRes = await postForm("/oauth/token", {
      grant_type: "refresh_token",
      refresh_token: tokens.refresh_token,
      client_id: "delulu-cli",
    });
    expect(refreshRes.status).toBe(200);

    const rotated = (await refreshRes.json()) as { access_token: string };
    const introspect = async (token: string) => {
      const response = await postForm("/oauth/introspect", { token });
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("no-store");
      return response.json();
    };
    expect(await introspect(rotated.access_token)).toMatchObject({
      active: true,
      scopes: ["posts:read"],
      aud: ISSUER,
    });
    expect((await get("/v1/me", rotated.access_token)).status).toBe(200);

    // Reusing the now-rotated refresh token is rejected.
    const reuseRes = await postForm("/oauth/token", {
      grant_type: "refresh_token",
      refresh_token: tokens.refresh_token,
      client_id: "delulu-cli",
    });
    expect(reuseRes.status).toBe(400);
    const reuseBody = (await reuseRes.json()) as { error: string };
    expect(reuseBody.error).toBe("invalid_grant");
    for (const token of [tokens.access_token, rotated.access_token]) {
      expect(await introspect(token)).toEqual({ active: false });
      expect((await get("/v1/me", token)).status).toBe(401);
    }
  });
});

describe("account API request admission", () => {
  async function paidWorkspace(workspaceId = makeId(WorkspaceId)) {
    const session = `test-token:bound_${crypto.randomUUID()}`;
    const { user } = (await (await get("/v1/me", session)).json()) as {
      user: { id: string };
    };
    await Effect.runPromise(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`INSERT INTO subscriptions(id,billing_owner_user_id,plan,status,provider_subscription_id,current_period_start,current_period_end)
VALUES(${crypto.randomUUID()},${user.id},'ECHO','active',${crypto.randomUUID()},now(),now()+interval '1 month')`;
        yield* sql`INSERT INTO workspaces(id,name,billing_owner_user_id) VALUES(${workspaceId},'Other workspace',${user.id})`;
        yield* sql`INSERT INTO workspace_members(id,workspace_id,user_id,role) VALUES(${makeId(MemberId)},${workspaceId},${user.id},'owner')`;
      }).pipe(Effect.provide(TestPg))
    );
    return { workspaceId, session };
  }

  it("checks the original post revision before webhook delivery replay", async () => {
    const { workspaceId, session } = await paidWorkspace(postWebhookWorkspace);
    const postId = makeId(PostId);
    const revisionId = await Effect.runPromise(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`INSERT INTO posts (id,workspace_id,status,content,created_by_member_id,source)
SELECT ${postId},${workspaceId},'published',${JSON.stringify({ groups: [{ id: makeId(PostGroupId), isDefault: true, segments: [{ text: "hello", media: [] }] }] })}::jsonb,id,'api' FROM workspace_members WHERE workspace_id=${workspaceId}`;
        const [revision] = yield* sql<{
          id: string;
        }>`SELECT id FROM post_revisions WHERE post_id=${postId}`;
        return revision.id;
      }).pipe(Effect.provide(TestPg))
    );
    const data = {
      postId,
      revisionId,
      published: 1,
      failed: 0,
      status: "published",
    };
    const { calls, keys, attempt, event } = deliveryFixture(
      workspaceId,
      "post.completed",
      data
    );
    try {
      const path = `/v1/workspaces/${workspaceId}/webhooks/post.completed/events/${event.eventId}/replay`;
      const send = () => postJson(path, { attemptId: attempt.id }, session);
      data.revisionId = makeId(PostRevisionId);
      expect((await send()).status).toBe(404);
      expect(keys).toHaveLength(0);
      data.revisionId = revisionId;
      expect((await send()).status).toBe(200);
      await Effect.runPromise(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          yield* sql`UPDATE posts SET deleted_at=now() WHERE id=${postId}`;
        }).pipe(Effect.provide(TestPg))
      );
      expect((await send()).status).toBe(404);
      expect(keys).toHaveLength(1);
    } finally {
      calls.mockRestore();
    }
  });

  it("isolates webhook delivery logs and replays only failed attempts to the original endpoint", async () => {
    const { workspaceId, session } = await paidWorkspace(webhookWorkspace);
    const issue = async (scopes: string[]) => {
      const result = await postJson(
        `/v1/workspaces/${workspaceId}/api-keys`,
        { name: "Webhook access", role: "admin", scopes },
        session
      );
      expect(result.status).toBe(200);
      return ((await result.json()) as { token: string }).token;
    };
    await seedPublishingConnection(workspaceId);
    const connectionId = await Effect.runPromise(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const [row] = yield* sql<{
          id: string;
        }>`SELECT id FROM connections WHERE workspace_id=${workspaceId}`;
        return row.id;
      }).pipe(Effect.provide(TestPg))
    );
    const root = `/v1/workspaces/${workspaceId}/webhooks/analytics.completed/events`;
    const attempts = root + "/evt_job_unique/attempts";
    const replay = root + "/evt_job_unique/replay";
    const { timestamp, event, payload, attempt, endpoint, keys, calls } =
      deliveryFixture(workspaceId, "analytics.completed", {
        connectionId,
        windowDays: 7,
        since: "2026-12-01",
        until: "2026-12-08",
      });
    try {
      expect((await get(root)).status).toBe(401);
      expect(
        (await get(root, `test-token:outside_${crypto.randomUUID()}`)).status
      ).toBe(403);
      expect(
        (
          await get(
            root.replace("analytics.completed", "post.completed"),
            session
          )
        ).status
      ).toBe(404);
      const reader = await issue(["webhooks:read"]);
      const writer = await issue(["webhooks:write"]);
      const send = (token = writer) =>
        postJson(replay, { attemptId: attempt.id }, token);
      expect((await get(root, writer)).status).toBe(403);
      expect(
        (await get(root.replace(workspaceId, makeId(WorkspaceId)), reader))
          .status
      ).toBe(403);
      expect((await send(reader)).status).toBe(403);
      expect(calls).not.toHaveBeenCalled();
      const listed = await get(root + "?cursor=next%2Bcursor", reader);
      expect(listed.status).toBe(200);
      expect(listed.headers.get("cache-control")).toBe("no-store");
      expect(await listed.json()).toEqual({
        data: [{ id: event.eventId, type: event.eventType, timestamp }],
        nextCursor: "next-page",
      });
      const log = await get(attempts, reader);
      expect(log.status).toBe(200);
      expect(await log.json()).toEqual({
        data: [
          {
            id: attempt.id,
            endpointId: attempt.endpointId,
            timestamp,
            status: "failed",
            httpStatus: 503,
            durationMs: 96,
            trigger: "scheduled",
          },
        ],
        nextCursor: null,
      });
      payload.workspaceId = makeId(WorkspaceId);
      expect((await send()).status).toBe(404);
      payload.workspaceId = workspaceId;
      attempt.msgId = "msg_other";
      expect((await send()).status).toBe(404);
      expect((await get(attempts, reader)).status).toBe(503);
      attempt.msgId = event.id;
      attempt.status = 0;
      expect((await send()).status).toBe(409);
      attempt.status = 2;
      endpoint.disabled = true;
      expect((await send()).status).toBe(409);
      endpoint.disabled = false;
      endpoint.url = "https://other.example.test";
      expect((await send()).status).toBe(409);
      endpoint.url = attempt.url;
      endpoint.filterTypes = ["post.completed"];
      expect((await send()).status).toBe(409);
      endpoint.filterTypes = [event.eventType];
      endpoint.channels = ["restricted"];
      expect((await send()).status).toBe(409);
      endpoint.channels = [];
      expect(keys).toEqual([]);
      for (let i = 0; i < 2; i++) {
        const response = await send();
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({
          accepted: true,
          eventId: event.eventId,
          attemptId: attempt.id,
        });
      }
      expect(keys).toHaveLength(2);
      expect(keys[0]).toBeTruthy();
      expect(keys[1]).toBe(keys[0]);
      calls.mockRejectedValueOnce(new Error("sensitive"));
      const unavailable = await get(attempts, reader);
      expect(unavailable.status).toBe(503);
      expect(await unavailable.text()).not.toContain("sensitive");
      const original = calls.getMockImplementation()!;
      const revokeDuringLookup = () =>
        calls.mockImplementationOnce(async (input, init) => {
          const response = await original(input, init);
          await Effect.runPromise(
            Effect.gen(function* () {
              const sql = yield* SqlClient.SqlClient;
              yield* sql`UPDATE api_keys SET revoked_at=now() WHERE workspace_id=${workspaceId}`;
            }).pipe(Effect.provide(TestPg))
          );
          return response;
        });
      revokeDuringLookup();
      expect((await send()).status).toBe(401);
      expect(keys).toHaveLength(2);
      for (const path of [root + "?cursor=next%2Bcursor", attempts]) {
        const fresh = await issue(["webhooks:read"]);
        revokeDuringLookup();
        expect((await get(path, fresh)).status).toBe(401);
      }
      await Effect.runPromise(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          yield* sql`UPDATE connections SET disconnected_at=now() WHERE id=${connectionId}`;
        }).pipe(Effect.provide(TestPg))
      );
      expect((await send(session)).status).toBe(404);
      expect(keys).toHaveLength(2);
    } finally {
      calls.mockRestore();
    }
  });

  it("pins CLI approval to a reviewed post using scoped credentials", async () => {
    const { workspaceId, session } = await paidWorkspace();
    const connectionId = await seedPublishingConnection(workspaceId);
    const groupId = makeId(PostGroupId);
    const scheduledAt = new Date(Date.now() + 3_600_000).toISOString();
    const root = "/v1/workspaces/" + workspaceId;
    const created = await postJson(
      root + "/posts",
      {
        intent: "schedule",
        submitForReview: true,
        groups: [
          {
            id: groupId,
            isDefault: true,
            segments: [{ text: "CLI review", media: [] }],
          },
        ],
        targets: [
          {
            connectionId,
            groupId,
            scheduledAt,
            settings: {
              platform: "THREADS",
              values: { replyControl: "everyone" },
            },
          },
        ],
      },
      session
    );
    expect(created.status).toBe(200);
    const { id, selectedRevisionId, targets } = (await created.json()) as {
      id: string;
      selectedRevisionId: string;
      targets: { id: string }[];
    };
    const filteredPosts = async (status: string) => {
      const response = await get(
        root + "/posts?limit=1&offset=0&status=" + status,
        session
      );
      expect(response.status).toBe(200);
      return response.json();
    };
    expect(await filteredPosts("pending_review")).toMatchObject({
      data: [{ id, workspaceId, status: "pending_review" }],
      total: 1,
      limit: 1,
      offset: 0,
    });
    const deliveries = () =>
      preparedJobs.filter(
        ({ key }) => key === "publish-target:" + targets[0]!.id
      );
    await withCliHome(async (runScopedCli) => {
      const login = async (scopes: string[]) => {
        const issued = await postJson(
          root + "/api-keys",
          { name: "Review CLI", role: "approver", scopes },
          session
        );
        expect(issued.status).toBe(200);
        const { token } = (await issued.json()) as { token: string };
        return (...args: string[]) =>
          runScopedCli({ get, post: postJson, token, workspaceId }, [
            "review",
            id,
            ...args,
          ]);
      };
      const read = await login(["posts:read", "reviews:read"]);
      expect(JSON.parse(await read("--preview")).data).toMatchObject({
        revisionId: selectedRevisionId,
        postId: id,
        deliveries: [
          {
            connectionId,
            groupId,
            scheduledAt,
            segments: [{ text: "CLI review" }],
          },
        ],
      });
      await expect(
        read("--approve", "--revision", selectedRevisionId)
      ).rejects.toMatchObject({ code: 4 });
      const decide = await login([
        "posts:read",
        "reviews:read",
        "reviews:write",
      ]);
      await expect(
        decide("--approve", "--revision", makeId(PostRevisionId))
      ).rejects.toMatchObject({ code: 6 });
      expect(deliveries()).toHaveLength(0);
      const approve = () =>
        decide("--approve", "--revision", selectedRevisionId);
      expect(JSON.parse(await approve()).data).toMatchObject({
        state: "approved",
        revisionId: selectedRevisionId,
      });
      expect(JSON.parse(await approve()).summary.replayed).toBe(true);
      expect(await filteredPosts("pending_review")).toMatchObject({
        data: [],
        total: 0,
      });
      expect(await filteredPosts("scheduled")).toMatchObject({
        data: [{ id, workspaceId, status: "scheduled" }],
        total: 1,
      });
      expect(deliveries()).toHaveLength(1);
      expect(deliveries()[0]?.job).toMatchObject({
        runAt: Date.parse(scheduledAt),
        payload: { revisionId: selectedRevisionId },
      });
    });
  });

  for (const [language, installed] of [
    ["JavaScript", process.env.DELULU_TEST_JS_SDK],
    ["Python", process.env.DELULU_TEST_PYTHON_SDK],
  ] as const) {
    if (!installed) {
      continue;
    }
    it(`schedules a reviewed post through the installed ${language} SDK`, async () => {
      const { workspaceId, session } = await paidWorkspace();
      const profile = String(Date.now());
      const remoteId = profile + "1";
      const access = await Effect.runPromise(
        makeTokenCipher("e2e-encryption-secret").encrypt("sdk-test")
      );
      await seedPublishingConnection(workspaceId, profile, access.ciphertext);
      // Force the only Threads destination onto the second accounts page.
      await Effect.runPromise(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          yield* sql`INSERT INTO connections
            (id, workspace_id, platform, profile_id, access_token, created_at)
            SELECT ${makeId(ConnectionId)} || n, ${workspaceId}, 'INSTAGRAM',
              ${workspaceId} || n, 'unused', now() + interval '1 second'
            FROM generate_series(1, 100) n`;
        }).pipe(Effect.provide(TestPg))
      );
      const issue = async (role: string, scopes: string[]) => {
        const created = await postJson(
          `/v1/workspaces/${workspaceId}/api-keys`,
          { name: "SDK " + role, role, scopes },
          session
        );
        expect(created.status).toBe(200);
        return ((await created.json()) as { token: string }).token;
      };
      const author = await issue("owner", [
        "media:write",
        "accounts:read",
        "posts:write",
        "posts:read",
      ]);
      const reviewer = await issue("approver", [
        "reviews:read",
        "reviews:write",
        "posts:read",
      ]);
      const observer = await issue("viewer", ["posts:read"]);
      const reader = await issue("viewer", ["posts:read", "stats:read"]);
      const client = installedPostClient(
        get,
        postJson,
        workspaceId,
        language,
        installed
      );
      const recovered = JSON.parse(await client(author, "recover"));
      expect(recovered.status).toBe("ready");
      const submission = await client(author, "submit");
      const {
        postId,
        targetId,
        revisionId,
        scheduledAt,
        connectionId,
        mediaId,
      } = JSON.parse(submission);
      expect(mediaId).toEqual(expect.any(String));
      expect(mediaId).not.toBe(recovered.mediaId);
      const deliveries = () =>
        preparedJobs.filter(({ key }) => key === "publish-target:" + targetId);
      expect(deliveries()).toHaveLength(0);
      expect(JSON.parse(await client(reviewer, "approve", submission))).toEqual(
        { status: "scheduled", postId }
      );
      expect(deliveries()).toHaveLength(1);
      const job = deliveries()[0]?.job;
      if (!job) {
        throw new Error("Expected approved delivery");
      }
      expect(job).toMatchObject({
        workspaceId,
        payload: { _tag: "PublishTarget", targetId, revisionId },
        runAt: Date.parse(scheduledAt),
      });
      let calls = 0;
      const execute = () =>
        publishTarget(job, base, async (platform, context) => {
          calls++;
          expect(platform).toBe("THREADS");
          expect(context.socialProviderId).toBe(connectionId);
          expect(context.content.postId).toBe(postId);
          expect(context.content.content[0]?.text).toBe("Release notes");
          expect(context.content.content[0]?.media).toMatchObject([
            {
              mediaType: "IMAGE",
              altText: "Release icon",
              url:
                "https://media.delulu.social/" +
                workspaceId +
                "/" +
                mediaId +
                ".png",
            },
          ]);
          return {
            status: "PUBLISHED",
            result: {
              platformPostId: remoteId,
              platformPostUrl: "https://threads.example.test/post/" + targetId,
              platformId: context.socialProviderId,
              postId,
              postedAt: new Date(),
            },
          };
        });
      expect(await execute()).toBe(Date.parse(scheduledAt));
      expect(calls).toBe(0);
      const clock = vi
        .spyOn(Date, "now")
        .mockReturnValue(Date.parse(scheduledAt));
      try {
        await execute();
        await execute();
      } finally {
        clock.mockRestore();
      }
      expect(calls).toBe(1);
      const provider = threadsInsightsFixture(profile, remoteId);
      try {
        expect(
          JSON.parse(await client(observer, "target", submission))
        ).toEqual({
          status: "published",
          targetId,
          remoteId,
        });
        expect(provider).not.toHaveBeenCalled();
        expect(JSON.parse(await client(reader, "receipt", submission))).toEqual(
          {
            status: "published",
            postId,
            remoteId,
          }
        );
        expect(provider).toHaveBeenCalledTimes(4);
      } finally {
        provider.mockRestore();
      }
      if (language === "JavaScript") {
        const args = [
          "delivery",
          postId,
          "--revision",
          revisionId,
          "--target",
          targetId,
        ];
        await withCliHome(async (runScopedCli) => {
          const cli = (token: string, ...options: string[]) =>
            runScopedCli({ get, workspaceId, token }, [...args, ...options]);
          expect(JSON.parse(await cli(observer)).data).toMatchObject({
            target: { id: targetId, platformPostId: remoteId },
            metrics: null,
            reporting: null,
          });
          await expect(cli(observer, "--metrics")).rejects.toMatchObject({
            code: 4,
          });
          expect(JSON.parse(await cli(reader, "--metrics")).data).toMatchObject(
            {
              target: { id: targetId, revisionId, platformPostId: remoteId },
              metrics: {
                id: remoteId,
                receipt: { postId, targetId },
                impressions: 37,
                engagements: 0,
                reach: null,
              },
              reporting: { workspaceId, connectionId, windowDays: 7 },
            }
          );
        });
        const scope = "posts:read stats:read";
        const start = await postForm("/oauth/device/authorize", {
          client_id: "delulu-cli",
          scope,
          resource: ISSUER,
          workspace_id: workspaceId,
        });
        expect(start.status).toBe(200);
        const device = (await start.json()) as {
          user_code: string;
          device_code: string;
        };
        const approval = await postJson(
          "/oauth/device/approve",
          { user_code: device.user_code, scope, workspace_id: workspaceId },
          session
        );
        expect(approval.status).toBe(200);
        const exchange = await postForm("/oauth/token", {
          grant_type: "urn:ietf:params:oauth:grant-type:device_code",
          device_code: device.device_code,
          client_id: "delulu-cli",
        });
        expect(exchange.status).toBe(200);
        const { access_token: token } = (await exchange.json()) as {
          access_token: string;
        };
        vi.stubEnv("DELULU_API_URL", ISSUER);
        vi.stubEnv("API_RESOURCE", ISSUER);
        const requests: string[] = [];
        // Route the hosted handler through the actual test issuer and API.
        // A warm report should require no further provider calls.
        const upstream = vi
          .spyOn(globalThis, "fetch")
          .mockImplementation(async (input, init) => {
            const req = new Request(input, init);
            const url = new URL(req.url);
            if (url.origin !== ISSUER) {
              throw new Error("Unexpected external request");
            }
            requests.push(url.pathname);
            return handler(req);
          });
        try {
          const { POST } = await import("../../app/app/mcp/route");
          const hosted = (action: string) =>
            runConsumer({
              get,
              workspaceId,
              installed,
              token,
              submission,
              command: process.execPath,
              args: ["reviewed-post.mjs", action],
              mcp: POST,
            });
          expect(JSON.parse(await hosted("hosted"))).toEqual({
            targetId,
            remoteId,
          });
          expect(requests).toEqual([
            "/oauth/introspect",
            "/oauth/introspect",
            "/v1/workspaces/" + workspaceId + "/posts/" + postId,
            "/v1/workspaces/" +
              workspaceId +
              "/analytics/connections/" +
              connectionId +
              "/insights",
          ]);
          expect((await postForm("/oauth/revoke", { token })).status).toBe(200);
          requests.length = 0;
          expect(JSON.parse(await hosted("revoked"))).toEqual({
            revoked: true,
          });
          expect(requests).toEqual(["/oauth/introspect"]);
        } finally {
          upstream.mockRestore();
          vi.unstubAllEnvs();
        }
      }
    });
  }
  it("publishes only the public SDK contract through OpenAPI and Scalar while keeping app routes active", async () => {
    const sdk = JSON.parse(
      await readFile(
        new URL("../../../packages/sdk/openapi.json", import.meta.url),
        "utf8"
      )
    );
    const response = await get("/openapi.json");
    expect(response.status).toBe(200);
    const spec = (await response.json()) as typeof sdk;
    expect(Object.keys(spec.paths).sort()).toEqual(
      Object.keys(sdk.paths).sort()
    );
    expect(spec.paths).toEqual(sdk.paths);
    expect(spec.components).toEqual(sdk.components);
    const docs = await get("/docs");
    expect(docs.status).toBe(200);
    const html = await docs.text();
    expect(html).toContain("posts.create");
    expect(html).not.toContain("agentComputer.execute");
    expect(html).not.toContain("/v1/me/email-preferences");
    expect((await get("/v1/me")).status).toBe(401);
  });

  it("pages a batch with identical creation times in stable media ID order", async () => {
    const { workspaceId, session } = await paidWorkspace();
    const path = `/v1/workspaces/${workspaceId}/media`;
    const files = Array.from({ length: 8 }, (_, i) => ({
      filename: i + ".png",
      contentType: "image/png",
      sizeBytes: 64,
    }));
    const upload = await postJson(path + "/uploads", files, session);
    expect(upload.status).toBe(200);
    const batch = (await upload.json()) as { mediaId: string }[];
    const expected = batch
      .map((item) => item.mediaId)
      .sort()
      .reverse();
    const ids: string[] = [];
    for (let offset = 0; offset < files.length; offset += 2) {
      const response = await get(path + "?limit=2&offset=" + offset, session);
      expect(response.status).toBe(200);
      const page = (await response.json()) as { data: { id: string }[] };
      expect(page).toMatchObject({ total: 8, limit: 2, offset });
      ids.push(...page.data.map((item) => item.id));
    }
    expect(ids).toEqual(expected);
  });

  it("limits workspace discovery to the credential binding", async () => {
    const { workspaceId, session } = await paidWorkspace();
    expect(
      await (await get("/v1/me/workspaces", session)).json()
    ).toMatchObject({ total: 2 });
    const created = await postJson(
      `/v1/workspaces/${workspaceId}/api-keys`,
      { name: "Bound workspace", role: "owner", scopes: ["accounts:read"] },
      session
    );
    expect(created.status).toBe(200);
    const { token } = (await created.json()) as { token: string };
    expect(await (await get("/v1/me/workspaces", token)).json()).toMatchObject({
      data: [{ workspaceId }],
      total: 1,
      limit: 1,
    });
    expect(await (await get("/v1/me", token)).json()).toMatchObject({
      personalWorkspace: null,
    });
    if (process.env.DELULU_TEST_PYTHON_SDK) {
      expect(await verifyPythonAccess(get, workspaceId, token)).toBe(
        "verified"
      );
    }
  });
  it("admits one actual concurrent API request at the remaining monthly boundary", async () => {
    const sessionToken = `test-token:api-budget-${crypto.randomUUID()}`;
    const me = (await (await get("/v1/me", sessionToken)).json()) as {
      user: { id: string };
    };
    const workspaces = (await (
      await get("/v1/me/workspaces", sessionToken)
    ).json()) as { data: { workspaceId: string }[] };
    const workspaceId = workspaces.data[0]!.workspaceId;
    await Effect.runPromise(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`INSERT INTO subscriptions(id,billing_owner_user_id,plan,status,provider_subscription_id,current_period_start,current_period_end,api_requests_per_month)
        VALUES(${crypto.randomUUID()},${me.user.id},'ECHO','active',${crypto.randomUUID()},now(),now()+interval '1 month',149999)`;
      }).pipe(Effect.provide(TestPg))
    );
    const legacyUpload = await postJson(
      `/v1/workspaces/${workspaceId}/media/uploads`,
      [{ filename: "photo.png", contentType: "image/png" }],
      sessionToken
    );
    expect(legacyUpload.status).toBe(422);
    const created = await postJson(
      `/v1/workspaces/${workspaceId}/api-keys`,
      { name: "Quota boundary", role: "owner", scopes: ["posts:read"] },
      sessionToken
    );
    expect(created.status).toBe(200);
    const key = (await created.json()) as { token: string };
    const responses = await Promise.all(
      Array.from({ length: 8 }, () =>
        get(`/v1/workspaces/${workspaceId}/posts`, key.token)
      )
    );
    expect(responses.filter((r) => r.status === 200)).toHaveLength(1);
    expect(responses.filter((r) => r.status === 402)).toHaveLength(7);
    const usage = await Effect.runPromise(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        return yield* sql<{
          usage: string;
          reservations: string;
        }>`SELECT api_requests_per_month::text AS usage,(SELECT count(*) FROM quota_reservations r WHERE r.billing_account_id=s.billing_account_id AND resource='apiRequestsPerMonth')::text AS reservations FROM subscriptions s WHERE billing_owner_user_id=${me.user.id}`;
      }).pipe(Effect.provide(TestPg))
    );
    expect(usage[0]).toEqual({ usage: "150000", reservations: "0" });
    expect(
      (await get(`/v1/workspaces/${workspaceId}/posts`, sessionToken)).status
    ).toBe(200);
  });
});

it("lists assignable YouTube categories only for an active workspace connection", async () => {
  const token = "test-token:categories_" + crypto.randomUUID();
  const owner = (await (await get("/v1/me", token)).json()) as {
    personalWorkspace: { id: WorkspaceId };
  };
  const workspaceId = owner.personalWorkspace.id;
  const id = await Effect.runPromise(
    Effect.gen(function* () {
      const service = yield* ConnectionsService;
      yield* service.upsertFromOAuth(workspaceId, {
        socialType: "YOUTUBE",
        profileId: crypto.randomUUID(),
        accessToken: "fixture-access",
        refreshToken: "fixture-refresh",
        expiresIn: Date.now() + 86_400_000,
      });
      return (yield* service.list(workspaceId, 10, 0)).data[0]!.id;
    }).pipe(Effect.provide(base))
  );
  const path = "/v1/workspaces/" + workspaceId + "/connections/" + id;
  const url = path + "/youtube-categories?regionCode=";
  const fixture = {
    id: "27",
    snippet: { title: "Education", assignable: true },
  };
  const fetcher = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(
      Response.json({
        items: [
          fixture,
          { id: "99", snippet: { title: "Restricted", assignable: false } },
        ],
      })
    )
    .mockResolvedValueOnce(Response.json({ items: [fixture, fixture] }))
    .mockRejectedValue(new Error("unexpected request"));
  try {
    expect((await get(url + "US")).status).toBe(401);
    expect((await get(url + "us", token)).status).toBe(400);
    expect([403, 404]).toContain(
      (await get(url + "US", "test-token:other_" + crypto.randomUUID())).status
    );
    expect(fetcher).not.toHaveBeenCalled();
    const response = await get(url + "US", token);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual([{ id: "27", title: "Education" }]);
    const [endpoint, init] = fetcher.mock.calls[0]!;
    const request = new URL(String(endpoint));
    expect(request.origin + request.pathname).toBe(
      "https://www.googleapis.com/youtube/v3/videoCategories"
    );
    expect(request.searchParams.get("regionCode")).toBe("US");
    expect(request.searchParams.has("access_token")).toBe(false);
    expect(init?.redirect).toBe("manual");
    expect(new Headers(init?.headers).get("authorization")).toBe(
      "Bearer fixture-access"
    );
    expect((await get(url + "US", token)).status).toBe(503);
    expect(
      (
        await handler(
          new Request(ISSUER + path, {
            method: "DELETE",
            headers: { authorization: "Bearer " + token },
          })
        )
      ).status
    ).toBe(200);
    expect((await get(url + "US", token)).status).toBe(404);
    expect(fetcher).toHaveBeenCalledTimes(2);
  } finally {
    fetcher.mockRestore();
  }
});

it("pins the matching public Bluesky post and root without sending workspace credentials", async () => {
  const token = "test-token:bluesky_" + crypto.randomUUID();
  const owner = (await (await get("/v1/me", token)).json()) as {
    personalWorkspace: { id: WorkspaceId };
  };
  const workspaceId = owner.personalWorkspace.id;
  const id = await Effect.runPromise(
    Effect.gen(function* () {
      const service = yield* ConnectionsService;
      const created = yield* service.upsertFromOAuth(workspaceId, {
        socialType: "BLUESKY",
        profileId: `did:web:${crypto.randomUUID()}.example`,
        accessToken: "never-forward",
        refreshToken: "never-refresh",
        expiresIn: Date.now() + 86_400_000,
      });
      expect(created.status).toBe("created");
      return (yield* service.list(workspaceId, 10, 0)).data[0]!.id;
    }).pipe(Effect.provide(base))
  );
  const path = `/v1/workspaces/${workspaceId}/connections/${id}`;
  const lookup = (link: string) =>
    path + "/bluesky-post?link=" + encodeURIComponent(link);
  const did = "did:plc:u5cwb2mwiv2bfq53cjufe6yn";
  const post = {
    uri: `at://${did}/app.bsky.feed.post/3k43tv4rft22g`,
    cid: "bafyreig2fjxi3rptqdgylg7e5hmjl6mcke7rn2b6cugzlqq3i4zu6rq52q",
  };
  const root = { ...post, uri: post.uri.replace("3k43tv4rft22g", "original") };
  const handle = "author.example";
  const url = lookup(
    "https://bsky.app/profile/author.example/post/3k43tv4rft22g"
  );
  const record = {
    $type: "app.bsky.feed.post",
    text: "Summer",
    reply: { root },
  };
  const response = (name: string) =>
    Response.json({
      posts: [{ ...post, author: { did, handle: name }, record }],
    });
  const fetcher = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(Response.json({ did }))
    .mockResolvedValueOnce(response(handle))
    .mockResolvedValueOnce(Response.json({ did }))
    .mockResolvedValueOnce(response("changed.example"))
    .mockRejectedValue(new Error("unexpected lookup"));
  try {
    expect((await get(url)).status).toBe(401);
    expect([403, 404]).toContain(
      (await get(url, "test-token:other_" + crypto.randomUUID())).status
    );
    for (const link of [
      "https://bsky.app.evil.test/profile/author.example/post/test",
      "https://bsky.app/profile/author.example/post/..",
      "at://did:plc:other/app.bsky.feed.like/test",
    ]) {
      expect((await get(lookup(link), token)).status).toBe(400);
    }
    expect(fetcher).not.toHaveBeenCalled();
    const found = await get(url, token);
    expect(found.status).toBe(200);
    expect(await found.json()).toEqual({ post, root, handle, text: "Summer" });
    expect((await get(url, token)).status).toBe(503);
    for (const [endpoint, init] of fetcher.mock.calls) {
      const request = new URL(String(endpoint));
      expect(request.origin).toBe("https://public.api.bsky.app");
      expect(init?.redirect).toBe("manual");
      expect(new Headers(init?.headers).has("authorization")).toBe(false);
    }
    expect(
      new URL(String(fetcher.mock.calls[1]?.[0])).searchParams.get("uris")
    ).toBe(post.uri);
    const removed = await handler(
      new Request(ISSUER + path, {
        method: "DELETE",
        headers: { authorization: "Bearer " + token },
      })
    );
    expect(removed.ok).toBe(true);
    expect((await get(url, token)).status).toBe(404);
    expect(fetcher).toHaveBeenCalledTimes(4);
  } finally {
    fetcher.mockRestore();
  }
});

it("paginates Pinterest boards and sections only for an active workspace connection", async () => {
  const token = "test-token:boards_" + crypto.randomUUID();
  const owner = (await (await get("/v1/me", token)).json()) as {
    personalWorkspace: { id: WorkspaceId };
  };
  const workspaceId = owner.personalWorkspace.id;
  const id = await Effect.runPromise(
    Effect.gen(function* () {
      const service = yield* ConnectionsService;
      yield* service.upsertFromOAuth(workspaceId, {
        socialType: "PINTEREST",
        profileId: crypto.randomUUID(),
        accessToken: "fixture-access",
        refreshToken: "fixture-refresh",
        expiresIn: Date.now() + 86_400_000,
      });
      return (yield* service.list(workspaceId, 10, 0)).data[0]!.id;
    }).pipe(Effect.provide(base))
  );
  const path = "/v1/workspaces/" + workspaceId + "/connections/" + id;
  const url = path + "/pinterest-destinations";
  const board = { id: "123", name: "Summer" };
  const fetcher = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(
      Response.json({
        items: [
          { ...board, owner: { username: "private" } },
          { id: "555", name: "Promotions", is_ads_only: true },
        ],
        bookmark: "a+/=",
      })
    )
    .mockResolvedValueOnce(Response.json({ items: [], bookmark: null }))
    .mockResolvedValueOnce(
      Response.json({ items: [{ id: "789", name: "Travel" }] })
    )
    .mockResolvedValueOnce(Response.json({ items: [board, board] }))
    .mockResolvedValueOnce(Response.json({ items: [], bookmark: "again" }))
    .mockResolvedValueOnce(new Response(null, { status: 403 }))
    .mockRejectedValue(new Error("unexpected request"));
  try {
    expect((await get(url)).status).toBe(401);
    expect((await get(url + "?boardId=bad", token)).status).toBe(400);
    expect([403, 404]).toContain(
      (await get(url, "test-token:other_" + crypto.randomUUID())).status
    );
    expect(fetcher).not.toHaveBeenCalled();
    const boards = await get(url, token);
    expect(boards.status).toBe(200);
    expect(await boards.json()).toEqual({ items: [board], bookmark: "a+/=" });
    expect(
      await (await get(url + "?bookmark=a%2B%2F%3D", token)).json()
    ).toEqual({ items: [], bookmark: null });
    expect(await (await get(url + "?boardId=123", token)).json()).toEqual({
      items: [{ id: "789", name: "Travel" }],
      bookmark: null,
    });
    const [endpoint, init] = fetcher.mock.calls[0]!;
    expect(String(endpoint)).toBe(
      "https://api.pinterest.com/v5/boards?page_size=50"
    );
    expect(init?.redirect).toBe("manual");
    expect(new Headers(init?.headers).get("authorization")).toBe(
      "Bearer fixture-access"
    );
    expect(
      new URL(String(fetcher.mock.calls[1]![0])).searchParams.get("bookmark")
    ).toBe("a+/=");
    expect(String(fetcher.mock.calls[2]![0])).toBe(
      "https://api.pinterest.com/v5/boards/123/sections?page_size=50"
    );
    expect((await get(url, token)).status).toBe(503);
    expect((await get(url + "?bookmark=again", token)).status).toBe(503);
    expect((await get(url, token)).status).toBe(503);
    expect(
      (
        await handler(
          new Request(ISSUER + path, {
            method: "DELETE",
            headers: { authorization: "Bearer " + token },
          })
        )
      ).status
    ).toBe(200);
    expect((await get(url, token)).status).toBe(404);
    expect(fetcher).toHaveBeenCalledTimes(6);
  } finally {
    fetcher.mockRestore();
  }
});
