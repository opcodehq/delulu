import { Api } from "@delulu/contracts";
import { CurrentAuth } from "@delulu/core";
import { BillingAccountService } from "@delulu/services";
import { Effect, Layer } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import { AuthenticationLive } from "./auth-middleware";

export const BillingAccountHandlersLive = HttpApiBuilder.group(
  Api,
  "billingAccounts",
  Effect.fnUntraced(function* (handlers) {
    const accounts = yield* BillingAccountService;
    return handlers
      .handle("personal", () =>
        Effect.gen(function* () {
          return yield* accounts.getPersonal(yield* CurrentAuth);
        })
      )
      .handle("agency", ({ params }) =>
        Effect.gen(function* () {
          return yield* accounts.getAgency(yield* CurrentAuth, params.agencyId);
        })
      );
  })
).pipe(Layer.provide(AuthenticationLive));
