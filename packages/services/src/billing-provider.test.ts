import { Effect, Layer } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  BillingProviderConfig,
  BillingProviderService,
  billingProductId,
} from "./billing-provider";

const Config = Layer.succeed(BillingProviderConfig, {
  apiKey: "local-test-only",
  environment: "test_mode",
  appBaseUrl: "https://app.example.test",
});
const App = BillingProviderService.layer.pipe(Layer.provide(Config));
const checkout = Effect.gen(function* () {
  const provider = yield* BillingProviderService;
  return yield* provider.checkoutAccount({
    agencyId: "agency_studio",
    billingAccountId: "account_agency",
    checkoutIntentId: "intent_recorded",
    customerId: "customer_isolated",
    email: "shared@example.test",
    name: "Agency",
    plan: "VIBE",
    billingInterval: "YEARLY",
    currency: "INR",
    purpose: "purchase",
    idempotencyKey: "intent_recorded",
  });
}).pipe(Effect.provide(App));
afterEach(() => vi.unstubAllGlobals());

describe("account provider adapter", () => {
  it("pins the existing catalog, isolated customer and immutable intent metadata", async () => {
    const fetcher = vi.fn().mockResolvedValue(
      Response.json({
        checkout_url: "https://checkout.example.test/session/one",
        session_id: "session_one",
      })
    );
    vi.stubGlobal("fetch", fetcher);
    expect(await Effect.runPromise(checkout)).toEqual({
      url: "https://checkout.example.test/session/one",
      sessionId: "session_one",
    });
    const request = fetcher.mock.calls[0]![1] as RequestInit;
    const body = JSON.parse(request.body as string);
    expect(body).toMatchObject({
      customer: { customer_id: "customer_isolated" },
      billing_currency: "INR",
      product_cart: [
        {
          product_id: billingProductId("test_mode", "VIBE", "YEARLY", "INR"),
          quantity: 1,
        },
      ],
      metadata: {
        billing_account_id: "account_agency",
        checkout_intent_id: "intent_recorded",
        purpose: "purchase",
      },
    });
    expect(body.customer).not.toHaveProperty("email");
    expect(body.return_url).toBe(
      "https://app.example.test/agency/billing?agency=agency_studio&status=processing"
    );
  });

  it.each([
    [400, "rejected"],
    [409, "unknown"],
    [503, "unknown"],
  ] as const)("classifies HTTP %i without automatically repeating the provider write", async (status, outcome) => {
    const fetcher = vi
      .fn()
      .mockImplementation(() =>
        Promise.resolve(
          Response.json({ message: "Provider failed" }, { status })
        )
      );
    vi.stubGlobal("fetch", fetcher);
    const result = await Effect.runPromise(checkout.pipe(Effect.result));
    expect(result._tag).toBe("Failure");
    if (result._tag === "Failure") {
      expect(result.failure).toMatchObject({
        _tag: "BillingOperationFailure",
        outcome,
      });
    }
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("does not retry customer creation after a lost transport response", async () => {
    const fetcher = vi.fn().mockRejectedValue(new Error("Connection lost"));
    vi.stubGlobal("fetch", fetcher);
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const provider = yield* BillingProviderService;
        return yield* provider
          .createAccountCustomer({
            accountId: "account_agency",
            email: "shared@example.test",
            name: "Agency",
          })
          .pipe(Effect.result);
      }).pipe(Effect.provide(App))
    );
    expect(result._tag).toBe("Failure");
    if (result._tag === "Failure") {
      expect(result.failure).toMatchObject({
        _tag: "BillingOperationFailure",
        outcome: "unknown",
      });
    }
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  for (const operation of ["schedule", "undo", "credit"] as const) {
    it.each([
      400,
      503,
      "lost",
    ] as const)(`${operation} performs one provider write for %s and classifies its outcome`, async (status) => {
      const fetcher = vi
        .fn()
        .mockImplementation(() =>
          status === "lost"
            ? Promise.reject(new Error("Response lost"))
            : Promise.resolve(
                Response.json({ message: "Provider failed" }, { status })
              )
        );
      vi.stubGlobal("fetch", fetcher);
      const result = await Effect.runPromise(
        Effect.gen(function* () {
          const provider = yield* BillingProviderService;
          const action: Effect.Effect<unknown, unknown> =
            operation === "schedule"
              ? provider.scheduleCancellation({
                  subscriptionId: "sub-test",
                  reason: "unused",
                })
              : operation === "undo"
                ? provider.undoCancellation("sub-test")
                : provider.creditWallet({
                    customerId: "customer-test",
                    amountMinor: 1000,
                    currency: "USD",
                    idempotencyKey: "retention:request-test",
                  });
          return yield* action.pipe(Effect.result);
        }).pipe(Effect.provide(App))
      );
      expect(result._tag).toBe("Failure");
      if (result._tag === "Failure") {
        expect(result.failure).toMatchObject({
          _tag: "BillingOperationFailure",
          outcome: status === 400 ? "rejected" : "unknown",
        });
      }
      expect(fetcher).toHaveBeenCalledTimes(1);
    });
  }
});
