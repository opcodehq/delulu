import { generateKeyPairSync } from "node:crypto";
import { UnauthorizedError } from "@delulu/contracts";
import { ApiKeyId, makeId, SubscriptionId } from "@delulu/core";
import {
  BillingProviderService,
  CANCELLATION_CONFIRMATION,
  ClerkTokenVerifier,
  generateApiKey,
  RateLimiterService,
} from "@delulu/services";
import { Effect, Layer } from "effect";
import { SqlClient } from "effect/sql";
import { afterAll, expect, it } from "vitest";
import { buildWebHandler } from "../src/app";
import { makeBaseLayer, makePgLayer } from "../src/base-layer";
import type { Env } from "../src/env";

const subject = `cancellation-http-${crypto.randomUUID()}`;
let scheduled = 0;
let undone = 0;
let checkouts = 0;
const provider = Layer.succeed(
  BillingProviderService,
  BillingProviderService.of({
    scheduleCancellation: () =>
      Effect.sync(() => {
        scheduled++;
        return {};
      }),
    undoCancellation: () =>
      Effect.sync(() => {
        undone++;
        return {};
      }),
    creditWallet: () => Effect.void,
    portal: () => Effect.succeed("https://billing.example.test/portal"),
    checkout: () => Effect.succeed("https://billing.example.test/personal"),
    createAccountCustomer: () =>
      Effect.succeed({ customerId: `customer-${subject}` }),
    checkoutAccount: () =>
      Effect.sync(() => {
        checkouts++;
        return {
          url: "https://billing.example.test/account",
          sessionId: `checkout-${subject}`,
        };
      }),
  })
);
const env = {
  JOBS: {
    idFromName: (key: string) => key,
    get: () => ({ fetch: async () => Response.json({ ok: true }) }),
  },
  DATABASE_URL: process.env.DATABASE_URL,
  AS_SIGNING_KEY: generateKeyPairSync("ec", { namedCurve: "P-256" })
    .privateKey.export({ type: "pkcs8", format: "pem" })
    .toString(),
} as Env;
const Pg = makePgLayer(env);
const { handler, dispose } = buildWebHandler(
  makeBaseLayer(env, {
    billingProvider: provider,
    rateLimiter: RateLimiterService.inMemoryLayer({ sessionPerMinute: 200 }),
    clerk: Layer.succeed(
      ClerkTokenVerifier,
      ClerkTokenVerifier.of({
        verify: (token) =>
          token === "owner" || token === "outsider"
            ? Effect.succeed({ sub: `${subject}-${token}` })
            : Effect.fail(
                new UnauthorizedError({ message: "Invalid session" })
              ),
      })
    ),
  })
);
const call = (
  path: string,
  method = "GET",
  payload?: unknown,
  token = "owner"
) =>
  (handler as (request: Request) => Promise<Response>)(
    new Request(`http://api.test${path}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        ...(payload ? { "content-type": "application/json" } : {}),
      },
      body: payload ? JSON.stringify(payload) : undefined,
    })
  );
afterAll(() => dispose());
it("enforces financial scope on actual cancellation, undo and recovery HTTP contracts", async () => {
  const create = async (name: string) => {
    const response = await call("/v1/agencies", "POST", { name });
    expect(response.status).toBe(200);
    return (await response.json()) as { id: string };
  };
  const north = await create("North HTTP studio");
  const south = await create("South HTTP studio");
  await Effect.runPromise(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`UPDATE users SET email=${`${subject}@example.test`} WHERE external_id=${`${subject}-owner`}`;
      for (const agency of [north, south]) {
        yield* sql`INSERT INTO subscriptions(id,billing_account_id,billing_owner_user_id,provider_customer_id,provider_subscription_id,plan,status,current_period_start,paid_since,current_period_end,billing_interval,currency,recurring_amount_minor) SELECT ${makeId(SubscriptionId)},id,NULL,${`customer-${agency.id}`},${`subscription-${agency.id}`},'VIBE','active',now()-interval '31 days',now()-interval '31 days',now()+interval '30 days','MONTHLY','USD',1000 FROM billing_accounts WHERE agency_id=${agency.id}`;
      }
    }).pipe(Effect.provide(Pg))
  );
  const path = `/v1/agencies/${north.id}/billing/cancellation`;
  expect((await call(path, "GET", undefined, "outsider")).status).toBe(403);
  const started = await call(`${path}/start`, "POST", { reason: "unused" });
  expect(started.status).toBe(200);
  const request = (await started.json()) as { id: string };
  expect(
    (
      await call(
        `/v1/agencies/${south.id}/billing/cancellation/${request.id}/schedule`,
        "POST",
        { confirmation: CANCELLATION_CONFIRMATION }
      )
    ).status
  ).toBe(404);
  const scheduledResponse = await call(
    `${path}/${request.id}/schedule`,
    "POST",
    { confirmation: CANCELLATION_CONFIRMATION }
  );
  expect(scheduledResponse.status).toBe(200);
  expect((await scheduledResponse.json()).status).toBe("scheduled");
  expect(scheduled).toBe(1);
  expect((await call(`${path}/${request.id}/reactivate`, "POST")).status).toBe(
    200
  );
  expect(undone).toBe(1);
  const second = await call(`${path}/start`, "POST", { reason: "unused" });
  const recovery = (await second.json()) as { id: string };
  await Effect.runPromise(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`UPDATE cancellation_requests SET status='effective',scheduled_for=now()-interval '1 day',data_deletion_at=now()+interval '59 days' WHERE id=${recovery.id}`;
      yield* sql`UPDATE subscriptions SET status='cancelled' WHERE billing_account_id IN(SELECT id FROM billing_accounts WHERE agency_id=${north.id})`;
    }).pipe(Effect.provide(Pg))
  );
  const restored = await call(`${path}/${recovery.id}/reactivate`, "POST");
  expect(restored.status, await restored.clone().text()).toBe(200);
  expect((await restored.json()).recoveryUrl).toBe(
    "https://billing.example.test/account"
  );
  expect(checkouts).toBe(1);
  await Effect.runPromise(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`UPDATE cancellation_requests SET status='deleting' WHERE id=${recovery.id}`;
    }).pipe(Effect.provide(Pg))
  );
  expect((await call(`${path}/${recovery.id}/reactivate`, "POST")).status).toBe(
    409
  );
  expect(checkouts).toBe(1);
});

it("denies a personal payer's delegated read credential access to cancellation and portal controls", async () => {
  expect((await call("/v1/me")).status).toBe(200);
  const key = await generateApiKey();
  const workspaceId = await Effect.runPromise(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const rows = yield* sql<{
        workspaceId: string;
        memberId: string;
        userId: string;
      }>`SELECT w.id AS workspace_id,m.id AS member_id,u.id AS user_id FROM users u JOIN workspace_members m ON m.user_id=u.id JOIN workspaces w ON w.id=m.workspace_id WHERE u.external_id=${`${subject}-owner`} AND w.is_personal=true AND w.deleted_at IS NULL`;
      const row = rows[0]!;
      yield* sql`INSERT INTO subscriptions(id,billing_owner_user_id,provider_subscription_id,plan,status,current_period_start,current_period_end,billing_interval,currency,recurring_amount_minor) VALUES(${makeId(SubscriptionId)},${row.userId},${`personal-${subject}`},'VIBE','active',now()-interval '31 days',now()+interval '30 days','MONTHLY','USD',1000) ON CONFLICT(billing_owner_user_id) DO UPDATE SET status='active'`;
      yield* sql`INSERT INTO api_keys(id,workspace_id,created_by_member_id,name,key_prefix,key_hash,role,scopes) VALUES(${makeId(ApiKeyId)},${row.workspaceId},${row.memberId},'Delegated read fixture',${key.prefix},${key.hash},'owner',ARRAY['stats:read']::text[])`;
      return row.workspaceId;
    }).pipe(Effect.provide(Pg))
  );
  const path = `/v1/workspaces/${workspaceId}/billing`;
  expect(
    (await call(`${path}/cancellation`, "GET", undefined, key.token)).status
  ).toBe(403);
  expect(
    (
      await call(
        `${path}/cancellation/start`,
        "POST",
        { reason: "unused" },
        key.token
      )
    ).status
  ).toBe(403);
  expect(
    (await call(`${path}/portal`, "POST", undefined, key.token)).status
  ).toBe(403);
  expect((await call(`${path}/cancellation`)).status).toBe(200);
});
