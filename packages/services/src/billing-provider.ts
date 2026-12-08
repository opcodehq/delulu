import { ConflictError } from "@delulu/contracts";
import {
  PROD_PRODUCT_IDS,
  PROD_PRODUCT_IDS_INR,
  TEST_PRODUCT_IDS,
  TEST_PRODUCT_IDS_INR,
} from "@delulu/payments";
import DodoPayments, { APIError } from "dodopayments";
import { Context, Effect, Layer } from "effect";
import { BillingOperationFailure } from "./billing-operation";
import type { CancellationReason } from "./cancellation-policy";

export class BillingProviderConfig extends Context.Service<
  BillingProviderConfig,
  {
    readonly apiKey: string;
    readonly environment: "test_mode" | "live_mode";
    readonly appBaseUrl: string;
  }
>()("@delulu/services/BillingProviderConfig") {}

const checkoutOperationError = (message: string, error: unknown) =>
  new BillingOperationFailure({
    message,
    outcome:
      error instanceof APIError &&
      error.status !== undefined &&
      error.status >= 400 &&
      error.status < 500 &&
      error.status !== 408 &&
      error.status !== 409
        ? "rejected"
        : "unknown",
  });

const providerError = (message: string) =>
  new ConflictError({ message, resource: "subscription" });

export interface AccountCheckoutInput {
  readonly agencyId: string;
  readonly billingAccountId: string;
  readonly checkoutIntentId: string;
  readonly customerId: string;
  readonly email: string;
  readonly name: string;
  readonly plan: "VIBE";
  readonly billingInterval: "MONTHLY" | "YEARLY";
  readonly currency: "USD" | "INR";
  readonly purpose: "purchase" | "recovery" | "fresh_start";
  readonly idempotencyKey: string;
}

export const billingProductId = (
  environment: "test_mode" | "live_mode",
  plan: "ECHO" | "VIBE",
  interval: string | null,
  currency: string | null
) => {
  const products =
    environment === "live_mode"
      ? currency === "INR"
        ? PROD_PRODUCT_IDS_INR
        : PROD_PRODUCT_IDS
      : currency === "INR"
        ? TEST_PRODUCT_IDS_INR
        : TEST_PRODUCT_IDS;
  return interval === "YEARLY" ? products[plan].yearly : products[plan].monthly;
};
const operationError = (message: string, error: unknown) =>
  new BillingOperationFailure({
    message,
    outcome:
      error instanceof APIError &&
      error.status !== undefined &&
      error.status >= 400 &&
      error.status < 500 &&
      error.status !== 408 &&
      error.status !== 409
        ? "rejected"
        : "unknown",
  });

export class BillingProviderService extends Context.Service<
  BillingProviderService,
  {
    readonly createAccountCustomer: (input: {
      readonly accountId: string;
      readonly email: string;
      readonly name: string;
    }) => Effect.Effect<
      { readonly customerId: string },
      ConflictError | BillingOperationFailure
    >;
    readonly checkoutAccount: (
      input: AccountCheckoutInput
    ) => Effect.Effect<
      { readonly url: string; readonly sessionId: string },
      ConflictError | BillingOperationFailure
    >;
    readonly scheduleCancellation: (input: {
      readonly subscriptionId: string;
      readonly reason: CancellationReason;
      readonly comment?: string;
    }) => Effect.Effect<
      Readonly<Record<string, unknown>>,
      ConflictError | BillingOperationFailure
    >;
    readonly undoCancellation: (
      subscriptionId: string
    ) => Effect.Effect<
      Readonly<Record<string, unknown>>,
      ConflictError | BillingOperationFailure
    >;
    readonly creditWallet: (input: {
      readonly customerId: string;
      readonly amountMinor: number;
      readonly currency: string;
      readonly idempotencyKey: string;
    }) => Effect.Effect<void, ConflictError | BillingOperationFailure>;
    readonly portal: (
      customerId: string
    ) => Effect.Effect<string, ConflictError>;
    readonly checkout: (input: {
      readonly customerId?: string;
      readonly email?: string;
      readonly name?: string;
      readonly billingOwnerUserId: string;
      readonly plan: string;
      readonly billingInterval: string | null;
      readonly currency: string | null;
      readonly returnPath?: string;
      readonly idempotencyKey?: string;
    }) => Effect.Effect<string, ConflictError>;
  }
>()("@delulu/services/BillingProviderService") {
  static readonly layer = Layer.effect(
    BillingProviderService,
    Effect.gen(function* () {
      const config = yield* BillingProviderConfig;
      const client = new DodoPayments({
        bearerToken: config.apiKey,
        environment: config.environment,
      });
      const update = (subscriptionId: string, body: Record<string, unknown>) =>
        Effect.tryPromise({
          try: () =>
            client.subscriptions.update(subscriptionId, body as never, {
              maxRetries: 0,
            }) as unknown as Promise<Record<string, unknown>>,
          catch: (error) =>
            operationError(
              "Billing provider could not confirm the subscription update",
              error
            ),
        });
      return BillingProviderService.of({
        createAccountCustomer: (input) =>
          Effect.tryPromise({
            try: async () => {
              const result = await client.customers.create(
                { email: input.email, name: input.name },
                {
                  maxRetries: 0,
                  headers: {
                    "idempotency-key": `agency-customer:${input.accountId}`,
                  },
                }
              );
              if (!result.customer_id) {
                throw new Error("Missing provider customer identity");
              }
              return { customerId: result.customer_id };
            },
            catch: (error) =>
              checkoutOperationError(
                "Unable to create an isolated agency billing customer",
                error
              ),
          }),
        checkoutAccount: (input) =>
          Effect.tryPromise({
            try: async () => {
              const result = await client.checkoutSessions.create(
                {
                  product_cart: [
                    {
                      product_id: billingProductId(
                        config.environment,
                        input.plan,
                        input.billingInterval,
                        input.currency
                      ),
                      quantity: 1,
                    },
                  ],
                  billing_currency: input.currency,
                  customer: { customer_id: input.customerId },
                  metadata: {
                    billing_account_id: input.billingAccountId,
                    checkout_intent_id: input.checkoutIntentId,
                    purpose: input.purpose,
                  },
                  return_url: `${config.appBaseUrl}/agency/billing?agency=${encodeURIComponent(input.agencyId)}&status=processing`,
                  show_saved_payment_methods: true,
                  feature_flags: { allow_discount_code: true },
                },
                {
                  maxRetries: 0,
                  headers: { "idempotency-key": input.idempotencyKey },
                }
              );
              return { url: result.checkout_url, sessionId: result.session_id };
            },
            catch: (error) =>
              checkoutOperationError("Unable to start agency checkout", error),
          }),
        scheduleCancellation: (input) =>
          update(input.subscriptionId, {
            cancel_at_next_billing_date: true,
            cancel_reason: "cancelled_by_customer",
            cancellation_feedback: input.reason,
            cancellation_comment: input.comment ?? null,
          }),
        undoCancellation: (subscriptionId) =>
          update(subscriptionId, { cancel_at_next_billing_date: false }),
        creditWallet: (input) =>
          Effect.tryPromise({
            try: async () => {
              await client.customers.wallets.ledgerEntries.create(
                input.customerId,
                {
                  amount: input.amountMinor,
                  currency: input.currency as never,
                  entry_type: "credit",
                  idempotency_key: input.idempotencyKey,
                  reason: "One-cycle retention credit",
                },
                { maxRetries: 0 }
              );
            },
            catch: (error) =>
              operationError("Unable to confirm the retention credit", error),
          }),
        portal: (customerId) =>
          Effect.tryPromise({
            try: async () =>
              (
                await client.customers.customerPortal.create(customerId, {
                  send_email: false,
                })
              ).link,
            catch: () => providerError("Unable to open billing management"),
          }),
        checkout: (input) =>
          Effect.tryPromise({
            try: async () => {
              if (input.plan !== "ECHO" && input.plan !== "VIBE") {
                throw new Error("Unsupported recovery plan");
              }
              const productId = billingProductId(
                config.environment,
                input.plan,
                input.billingInterval,
                input.currency
              );
              return (
                await client.checkoutSessions.create(
                  {
                    product_cart: [{ product_id: productId, quantity: 1 }],
                    customer: input.customerId
                      ? { customer_id: input.customerId }
                      : {
                          email: input.email ?? "",
                          name: input.name ?? "Customer",
                        },
                    metadata: {
                      billing_owner_user_id: input.billingOwnerUserId,
                      recovery: "true",
                    },
                    return_url: `${config.appBaseUrl}${input.returnPath ?? "/billing?status=active"}`,
                    show_saved_payment_methods: true,
                    feature_flags: { allow_discount_code: true },
                  },
                  input.idempotencyKey
                    ? {
                        maxRetries: 0,
                        headers: { "idempotency-key": input.idempotencyKey },
                      }
                    : undefined
                )
              ).checkout_url;
            },
            catch: () => providerError("Unable to start recovery checkout"),
          }),
      });
    })
  );
}
