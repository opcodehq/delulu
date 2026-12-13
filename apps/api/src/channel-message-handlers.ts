import { Api } from "@delulu/contracts";
import { type AuthContext, CurrentAuth } from "@delulu/core";
import { ChannelMessageService } from "@delulu/services";
import { Effect, Layer } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import { AuthenticationLive } from "./auth-middleware";

const withAuth = <A, E, R>(
  run: (auth: AuthContext) => Effect.Effect<A, E, R>
) =>
  Effect.gen(function* () {
    return yield* run(yield* CurrentAuth);
  });

export const ChannelMessageHandlers = HttpApiBuilder.group(
  Api,
  "channelMessages",
  Effect.fnUntraced(function* (handlers) {
    const messages = yield* ChannelMessageService;
    return handlers
      .handle("list", ({ params, query }) =>
        withAuth((auth) =>
          messages.list(auth, params.workspaceId, query.cursor)
        )
      )
      .handle("get", ({ params }) =>
        withAuth((auth) => messages.get(auth, params.workspaceId, params.id))
      )
      .handle("create", ({ params, payload }) =>
        withAuth((auth) => messages.create(auth, params.workspaceId, payload))
      )
      .handle("save", ({ params, payload }) =>
        withAuth((auth) =>
          messages.save(auth, params.workspaceId, params.id, payload)
        )
      )
      .handle("send", ({ params, payload }) =>
        withAuth((auth) =>
          messages.send(auth, params.workspaceId, params.id, payload)
        )
      )
      .handle("edit", ({ params, payload }) =>
        withAuth((auth) =>
          messages.edit(auth, params.workspaceId, params.id, payload)
        )
      )
      .handle("cancel", ({ params }) =>
        withAuth((auth) =>
          messages.cancel(
            auth,
            params.workspaceId,
            params.id,
            params.deliveryId
          )
        )
      )
      .handle("retry", ({ params }) =>
        withAuth((auth) =>
          messages.retry(auth, params.workspaceId, params.id, params.deliveryId)
        )
      )
      .handle("resolve", ({ params, payload }) =>
        withAuth((auth) =>
          messages.resolve(
            auth,
            params.workspaceId,
            params.id,
            params.deliveryId,
            payload
          )
        )
      );
  })
).pipe(Layer.provide(AuthenticationLive));

export const ChannelDestinationHandlers = HttpApiBuilder.group(
  Api,
  "channelDestinations",
  Effect.fnUntraced(function* (handlers) {
    const messages = yield* ChannelMessageService;
    return handlers
      .handle("list", ({ params }) =>
        withAuth((auth) => messages.destinations(auth, params.workspaceId))
      )
      .handle("connectTelegram", ({ params, payload }) =>
        withAuth((auth) =>
          messages.connectTelegram(auth, params.workspaceId, payload)
        )
      )
      .handle("connectDiscord", ({ params, payload }) =>
        withAuth((auth) =>
          messages.connectDiscord(auth, params.workspaceId, payload)
        )
      )
      .handle("connectSlack", ({ params, payload }) =>
        withAuth((auth) =>
          messages.connectSlack(auth, params.workspaceId, payload)
        )
      )
      .handle("disconnect", ({ params }) =>
        withAuth((auth) =>
          messages.disconnect(auth, params.workspaceId, params.id)
        )
      )
      .handle("addDestination", ({ params, payload }) =>
        withAuth((auth) =>
          messages.addDestination(auth, params.workspaceId, params.id, payload)
        )
      )
      .handle("removeDestination", ({ params }) =>
        withAuth((auth) =>
          messages.removeDestination(
            auth,
            params.workspaceId,
            params.destinationId
          )
        )
      );
  })
).pipe(Layer.provide(AuthenticationLive));
