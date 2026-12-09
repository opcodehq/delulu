import { Api, ConflictError, NotFoundError } from "@delulu/contracts";
import { CurrentAuth } from "@delulu/core";
import {
  AgencyFundingService,
  CancellationService,
  EntitlementPolicy,
  requireBillingAccountAuthority,
} from "@delulu/services";
import { Effect, Layer } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import { SqlClient } from "effect/sql";
import { AuthenticationLive } from "./auth-middleware";

export const AgencyCancellationHandlersLive = HttpApiBuilder.group(
  Api,
  "agencyCancellations",
  Effect.fnUntraced(function* (handlers) {
    const cancellations = yield* CancellationService;
    const funding = yield* AgencyFundingService;
    const entitlements = yield* EntitlementPolicy;
    const sql = yield* SqlClient.SqlClient;
    const access = Effect.fn("AgencyCancellationHandlers.access")(function* (
      agencyId: string
    ) {
      yield* entitlements.requireBillingEnabled;
      const auth = yield* CurrentAuth;
      const accounts = yield* sql<{
        id: string;
      }>`SELECT id FROM billing_accounts WHERE kind = 'agency' AND agency_id = ${agencyId}`.pipe(
        Effect.orDie
      );
      if (!accounts[0]) {
        return yield* new NotFoundError({
          resource: "billing_account",
          message: "Agency billing account not found",
        });
      }
      yield* requireBillingAccountAuthority(auth, accounts[0].id);
      return { auth, billingAccountId: accounts[0].id };
    });
    return handlers
      .handle("cancellation", ({ params }) =>
        Effect.gen(function* () {
          const { auth, billingAccountId } = yield* access(params.agencyId);
          return yield* cancellations.getAccount(billingAccountId, auth);
        })
      )
      .handle("startCancellation", ({ params, payload }) =>
        Effect.gen(function* () {
          return yield* cancellations.startAccount({
            ...(yield* access(params.agencyId)),
            ...payload,
          });
        })
      )
      .handle("acceptCancellationOffer", ({ params }) =>
        Effect.gen(function* () {
          return yield* cancellations.acceptOfferAccount({
            ...(yield* access(params.agencyId)),
            requestId: params.id,
          });
        })
      )
      .handle("scheduleCancellation", ({ params, payload }) =>
        Effect.gen(function* () {
          return yield* cancellations.scheduleAccount({
            ...(yield* access(params.agencyId)),
            requestId: params.id,
            confirmation: payload.confirmation,
          });
        })
      )
      .handle("reactivateCancellation", ({ params }) =>
        Effect.gen(function* () {
          const scoped = yield* access(params.agencyId);
          const view = yield* cancellations.reactivateAccount({
            ...scoped,
            requestId: params.id,
          });
          if (view.status !== "effective") {
            return view;
          }
          const rows = yield* sql<{
            billingInterval: string;
            currency: string;
          }>`SELECT billing_interval, currency FROM subscriptions WHERE billing_account_id = ${scoped.billingAccountId}`.pipe(
            Effect.orDie
          );
          const sub = rows[0];
          if (
            !sub ||
            (sub.billingInterval !== "MONTHLY" &&
              sub.billingInterval !== "YEARLY") ||
            (sub.currency !== "USD" && sub.currency !== "INR")
          ) {
            return yield* new ConflictError({
              resource: "subscription",
              message:
                "The current subscription cannot be recovered through checkout. Contact support.",
            });
          }
          const checkout = yield* funding.checkout(
            scoped.auth,
            params.agencyId,
            {
              plan: "VIBE",
              interval: sub.billingInterval,
              currency: sub.currency,
              purpose: "recovery",
              idempotencyKey: `cancellation-recovery:${params.id}`,
            }
          );
          return { ...view, recoveryUrl: checkout.url };
        })
      )
      .handle("abandonCancellation", ({ params }) =>
        Effect.gen(function* () {
          return yield* cancellations.abandonAccount({
            ...(yield* access(params.agencyId)),
            requestId: params.id,
          });
        })
      );
  })
).pipe(Layer.provide(AuthenticationLive));
