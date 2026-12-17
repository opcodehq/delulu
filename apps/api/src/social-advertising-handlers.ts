import { Api } from "@delulu/contracts";
import { CurrentAuth } from "@delulu/core";
import {
  connectSocialAdAccount,
  disconnectSocialAdAccount,
  getSocialAdAccountReport,
  listSocialAdAccounts,
  listSocialAdCampaigns,
  WorkspaceAccessService,
} from "@delulu/services";
import { Effect, Layer } from "effect";
import { HttpEffect, HttpServerResponse } from "effect/http";
import { HttpApiBuilder } from "effect/http-api";
import { AuthenticationLive } from "./auth-middleware";

const noStore = HttpEffect.appendPreResponseHandler((_, response) =>
  Effect.succeed(
    HttpServerResponse.setHeader(response, "cache-control", "no-store")
  )
);

export const SocialAdvertisingHandlers = HttpApiBuilder.group(
  Api,
  "socialAdvertising",
  Effect.fnUntraced(function* (handlers) {
    const workspaces = yield* WorkspaceAccessService;
    return handlers
      .handle("listAccounts", ({ params }) =>
        Effect.gen(function* () {
          yield* noStore;
          const auth = yield* CurrentAuth;
          const access = yield* workspaces.require({
            workspaceId: params.workspaceId,
            auth,
            scope: "accounts:read",
          });
          return yield* listSocialAdAccounts(access.workspaceId);
        })
      )
      .handle("connectAccount", ({ params, payload }) =>
        Effect.gen(function* () {
          yield* noStore;
          const auth = yield* CurrentAuth;
          const access = yield* workspaces.require({
            workspaceId: params.workspaceId,
            auth,
            scope: "accounts:write",
          });
          return yield* connectSocialAdAccount(
            access.workspaceId,
            auth.userId,
            payload
          );
        })
      )
      .handle("disconnectAccount", ({ params }) =>
        Effect.gen(function* () {
          yield* noStore;
          const auth = yield* CurrentAuth;
          const access = yield* workspaces.require({
            workspaceId: params.workspaceId,
            auth,
            scope: "accounts:write",
          });
          return yield* disconnectSocialAdAccount(
            access.workspaceId,
            params.accountId
          );
        })
      )
      .handle("listCampaigns", ({ params, query }) =>
        Effect.gen(function* () {
          yield* noStore;
          const auth = yield* CurrentAuth;
          const access = yield* workspaces.require({
            workspaceId: params.workspaceId,
            auth,
            scope: "stats:read",
          });
          return yield* listSocialAdCampaigns(
            access.workspaceId,
            params.accountId,
            query.cursor
          );
        })
      )
      .handle("getReport", ({ params, payload }) =>
        Effect.gen(function* () {
          yield* noStore;
          const auth = yield* CurrentAuth;
          const access = yield* workspaces.require({
            workspaceId: params.workspaceId,
            auth,
            scope: "stats:read",
          });
          return yield* getSocialAdAccountReport(
            access.workspaceId,
            params.accountId,
            payload
          );
        })
      );
  })
).pipe(Layer.provide(AuthenticationLive));
