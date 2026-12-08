import { Api } from "@delulu/contracts";
import { CurrentAuth } from "@delulu/core";
import { AgencyService } from "@delulu/services";
import { Effect, Layer } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import { AuthenticationLive } from "./auth-middleware";

export const AgencyHandlersLive = HttpApiBuilder.group(
  Api,
  "agencies",
  Effect.fnUntraced(function* (handlers) {
    const agency = yield* AgencyService;
    return handlers
      .handle("list", () =>
        Effect.gen(function* () {
          return yield* agency.list(yield* CurrentAuth);
        })
      )
      .handle("create", ({ payload }) =>
        Effect.gen(function* () {
          return yield* agency.create(yield* CurrentAuth, payload);
        })
      )
      .handle("getBrand", ({ params }) =>
        Effect.gen(function* () {
          return yield* agency.getBrand(yield* CurrentAuth, params.agencyId);
        })
      )
      .handle("patchBrand", ({ params, payload }) =>
        Effect.gen(function* () {
          return yield* agency.patchBrand(
            yield* CurrentAuth,
            params.agencyId,
            payload
          );
        })
      );
  })
).pipe(Layer.provide(AuthenticationLive));
