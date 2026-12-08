import { Api } from "@delulu/contracts";
import { CurrentAuth } from "@delulu/core";
import { AgencyFundingService } from "@delulu/services";
import { Effect, Layer } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import { AuthenticationLive } from "./auth-middleware";

export const AgencyFundingHandlersLive = HttpApiBuilder.group(
  Api,
  "agencyFunding",
  Effect.fnUntraced(function* (handlers) {
    const service = yield* AgencyFundingService;
    return handlers
      .handle("list", () =>
        Effect.gen(function* () {
          return yield* service.list(yield* CurrentAuth);
        })
      )
      .handle("get", ({ params }) =>
        Effect.gen(function* () {
          return yield* service.get(yield* CurrentAuth, params.agencyId);
        })
      )
      .handle("checkout", ({ params, payload }) =>
        Effect.gen(function* () {
          return yield* service.checkout(
            yield* CurrentAuth,
            params.agencyId,
            payload
          );
        })
      )
      .handle("resumeCheckout", ({ params }) =>
        Effect.gen(function* () {
          return yield* service.resumeCheckout(
            yield* CurrentAuth,
            params.agencyId
          );
        })
      )
      .handle("portal", ({ params }) =>
        Effect.gen(function* () {
          return yield* service.portal(yield* CurrentAuth, params.agencyId);
        })
      );
  })
).pipe(Layer.provide(AuthenticationLive));
