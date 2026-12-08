import { Api } from "@delulu/contracts";
import { CurrentAuth } from "@delulu/core";
import { AgencyCustomerService } from "@delulu/services";
import { Effect, Layer } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import { AuthenticationLive } from "./auth-middleware";

export const AgencyCustomerHandlersLive = HttpApiBuilder.group(
  Api,
  "agencyCustomers",
  Effect.fnUntraced(function* (handlers) {
    const service = yield* AgencyCustomerService;
    return handlers
      .handle("list", ({ params }) =>
        Effect.gen(function* () {
          return yield* service.list(yield* CurrentAuth, params.agencyId);
        })
      )
      .handle("create", ({ params, payload }) =>
        Effect.gen(function* () {
          return yield* service.create(
            yield* CurrentAuth,
            params.agencyId,
            payload
          );
        })
      )
      .handle("access", ({ params }) =>
        Effect.gen(function* () {
          return yield* service.access(yield* CurrentAuth, params.agencyId);
        })
      )
      .handle("updateAccess", ({ params, payload }) =>
        Effect.gen(function* () {
          return yield* service.updateAccess(
            yield* CurrentAuth,
            params.agencyId,
            params.accessId,
            payload
          );
        })
      )
      .handle("revokeAccess", ({ params }) =>
        Effect.gen(function* () {
          return yield* service.revokeAccess(
            yield* CurrentAuth,
            params.agencyId,
            params.accessId
          );
        })
      )
      .handle("invitations", ({ params }) =>
        Effect.gen(function* () {
          return yield* service.invitations(
            yield* CurrentAuth,
            params.agencyId
          );
        })
      )
      .handle("invite", ({ params, payload }) =>
        Effect.gen(function* () {
          return yield* service.invite(
            yield* CurrentAuth,
            params.agencyId,
            payload
          );
        })
      )
      .handle("revokeInvitation", ({ params }) =>
        Effect.gen(function* () {
          return yield* service.revokeInvitation(
            yield* CurrentAuth,
            params.agencyId,
            params.invitationId
          );
        })
      )
      .handle("accept", ({ payload }) =>
        Effect.gen(function* () {
          return yield* service.accept(yield* CurrentAuth, payload.token);
        })
      );
  })
).pipe(Layer.provide(AuthenticationLive));
