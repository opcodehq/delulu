import { generateKeyPairSync } from "node:crypto";
import { UnauthorizedError } from "@delulu/contracts";
import { TEST_PRODUCT_IDS } from "@delulu/payments";
import {
  BillingProviderService,
  ClerkTokenVerifier,
  RateLimiterService,
} from "@delulu/services";
import { Effect, Layer } from "effect";
import { SqlClient } from "effect/sql";
import { afterAll, describe, expect, it } from "vitest";
import { buildWebHandler } from "../src/app";
import { makeBaseLayer, makePgLayer } from "../src/base-layer";
import type { Env } from "../src/env";

const subject = `agency_funding_http_${crypto.randomUUID()}`;
const secretBytes = new TextEncoder().encode(
  "agency-funding-local-webhook-secret"
);
const env = {
  DATABASE_URL:
    process.env.DATABASE_URL ??
    "postgres://delulu:delulu@localhost:5432/delulu",
  AS_SIGNING_KEY: generateKeyPairSync("ec", { namedCurve: "P-256" })
    .privateKey.export({ type: "pkcs8", format: "pem" })
    .toString(),
  DODO_WEBHOOK_SECRET: `whsec_${btoa(String.fromCharCode(...secretBytes))}`,
} as Env;
const Pg = makePgLayer(env);
const base = makeBaseLayer(env, {
  clerk: Layer.succeed(
    ClerkTokenVerifier,
    ClerkTokenVerifier.of({
      verify: (token) =>
        token === "owner" || token === "outsider"
          ? Effect.succeed({ sub: `${subject}_${token}` })
          : Effect.fail(new UnauthorizedError({ message: "Invalid session" })),
    })
  ),
  rateLimiter: RateLimiterService.inMemoryLayer({ sessionPerMinute: 200 }),
  billingProvider: Layer.succeed(
    BillingProviderService,
    BillingProviderService.of({
      createAccountCustomer: (input) =>
        Effect.succeed({ customerId: `http_customer_${input.accountId}` }),
      checkoutAccount: (input) =>
        Effect.succeed({
          url: `https://checkout.example.test/${input.checkoutIntentId}`,
          sessionId: `http_session_${input.checkoutIntentId}`,
        }),
      checkout: () => Effect.succeed("https://checkout.example.test/personal"),
      portal: () => Effect.succeed("https://billing.example.test/customer"),
      scheduleCancellation: () => Effect.succeed({}),
      undoCancellation: () => Effect.succeed({}),
      creditWallet: () => Effect.void,
    })
  ),
});
const { handler, dispose } = buildWebHandler(base);
afterAll(() => dispose());
const call = (
  path: string,
  method = "GET",
  payload?: unknown,
  token = "owner"
) =>
  (handler as (request: Request) => Promise<Response>)(
    new Request(`https://api.example.test${path}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        ...(payload ? { "content-type": "application/json" } : {}),
      },
      body: payload ? JSON.stringify(payload) : undefined,
    })
  );
const signedWebhook = async (
  eventId: string,
  payload: unknown,
  valid = true
) => {
  const body = JSON.stringify(payload);
  const timestamp = String(Math.floor(Date.now() / 1000));
  const key = await crypto.subtle.importKey(
    "raw",
    secretBytes,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const signature = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(`${eventId}.${timestamp}.${body}`)
  );
  return (handler as (request: Request) => Promise<Response>)(
    new Request("https://api.example.test/webhooks/dodo", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "webhook-id": eventId,
        "webhook-timestamp": timestamp,
        "webhook-signature": `v1,${valid ? btoa(String.fromCharCode(...new Uint8Array(signature))) : "invalid"}`,
      },
      body,
    })
  );
};

describe("account financial HTTP boundaries", () => {
  it("activates agency funding only after a valid signed intent-bound provider event", async () => {
    const agency = (await (
      await call("/v1/agencies", "POST", { name: "HTTP funded agency" })
    ).json()) as { id: string };
    const me = (await (await call("/v1/me")).json()) as {
      user: { id: string };
    };
    await Effect.runPromise(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`UPDATE users SET email = 'shared-financial@example.test' WHERE id = ${me.user.id}`;
      }).pipe(Effect.provide(Pg))
    );
    const accounts = await call("/v1/agency-billing");
    expect(accounts.status).toBe(200);
    const before = (await (
      await call(`/v1/agency-billing/${agency.id}`)
    ).json()) as { accountId: string; status: string };
    expect(before.status).toBe("unfunded");
    expect(
      (
        await call(
          `/v1/agency-billing/${agency.id}`,
          "GET",
          undefined,
          "outsider"
        )
      ).status
    ).toBe(403);
    const checkout = await call(
      `/v1/agency-billing/${agency.id}/checkout`,
      "POST",
      {
        plan: "VIBE",
        interval: "MONTHLY",
        currency: "USD",
        idempotencyKey: crypto.randomUUID(),
      }
    );
    expect(checkout.status).toBe(200);
    const purchase = (await checkout.json()) as { intentId: string };
    const payload = {
      type: "subscription.active",
      timestamp: new Date().toISOString(),
      data: {
        payload_type: "Subscription",
        subscription_id: `http_subscription_${crypto.randomUUID()}`,
        product_id: TEST_PRODUCT_IDS.VIBE.monthly,
        status: "active",
        previous_billing_date: new Date().toISOString(),
        next_billing_date: new Date(Date.now() + 30 * 86_400_000).toISOString(),
        payment_frequency_interval: "Month",
        currency: "USD",
        recurring_pre_tax_amount: 999,
        customer: {
          customer_id: `http_customer_${before.accountId}`,
          email: "shared-financial@example.test",
        },
        metadata: {
          billing_account_id: before.accountId,
          checkout_intent_id: purchase.intentId,
        },
      },
    };
    expect(
      (await signedWebhook(crypto.randomUUID(), payload, false)).status
    ).toBe(400);
    expect(
      await (await call(`/v1/agency-billing/${agency.id}`)).json()
    ).toMatchObject({ status: "unfunded" });
    const eventId = crypto.randomUUID();
    const accepted = await signedWebhook(eventId, payload);
    expect(accepted.status).toBe(200);
    expect(await accepted.json()).toEqual({ accepted: true, duplicate: false });
    expect(
      await (await call(`/v1/agency-billing/${agency.id}`)).json()
    ).toMatchObject({ status: "active", plan: "VIBE" });
    expect(await (await signedWebhook(eventId, payload)).json()).toEqual({
      accepted: true,
      duplicate: true,
    });
  });

  it("acknowledges and records unbound email-only money without assigning a personal subscription", async () => {
    const me = (await (await call("/v1/me")).json()) as {
      user: { id: string };
    };
    const eventId = crypto.randomUUID();
    const result = await signedWebhook(eventId, {
      type: "payment.succeeded",
      timestamp: new Date().toISOString(),
      data: {
        payload_type: "Payment",
        payment_id: crypto.randomUUID(),
        total_amount: 999,
        currency: "USD",
        status: "succeeded",
        customer: {
          customer_id: `unbound_${crypto.randomUUID()}`,
          email: "shared-financial@example.test",
        },
        metadata: {},
      },
    });
    expect(result.status).toBe(200);
    const stored = await Effect.runPromise(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const cases = yield* sql<{
          billingAccountId: string | null;
          reason: string;
        }>`SELECT billing_account_id, reason FROM billing_payment_reconciliation WHERE provider_event_id = ${eventId}`;
        const subscriptions =
          yield* sql`SELECT id FROM subscriptions WHERE billing_owner_user_id = ${me.user.id}`;
        return { cases, subscriptions };
      }).pipe(Effect.provide(Pg))
    );
    expect(stored.cases).toEqual([
      { billingAccountId: null, reason: "unresolved_account_identity" },
    ]);
    expect(stored.subscriptions).toHaveLength(0);
  });
});
