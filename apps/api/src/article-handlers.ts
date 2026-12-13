import { Api } from "@delulu/contracts";
import { CurrentAuth } from "@delulu/core";
import { ArticleService } from "@delulu/services";
import { Effect, Layer } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import { AuthenticationLive } from "./auth-middleware";

export const ArticleHandlers = HttpApiBuilder.group(
  Api,
  "articles",
  Effect.fnUntraced(function* (handlers) {
    const articles = yield* ArticleService;
    return handlers
      .handle("list", ({ params, query }) =>
        Effect.gen(function* () {
          return yield* articles.list(
            yield* CurrentAuth,
            params.workspaceId,
            query.cursor
          );
        })
      )
      .handle("get", ({ params }) =>
        Effect.gen(function* () {
          return yield* articles.get(
            yield* CurrentAuth,
            params.workspaceId,
            params.id
          );
        })
      )
      .handle("create", ({ params, payload }) =>
        Effect.gen(function* () {
          return yield* articles.create(
            yield* CurrentAuth,
            params.workspaceId,
            payload
          );
        })
      )
      .handle("save", ({ params, payload }) =>
        Effect.gen(function* () {
          return yield* articles.save(
            yield* CurrentAuth,
            params.workspaceId,
            params.id,
            payload
          );
        })
      )
      .handle("publish", ({ params, payload }) =>
        Effect.gen(function* () {
          return yield* articles.publish(
            yield* CurrentAuth,
            params.workspaceId,
            params.id,
            payload
          );
        })
      )
      .handle("cancel", ({ params }) =>
        Effect.gen(function* () {
          return yield* articles.cancel(
            yield* CurrentAuth,
            params.workspaceId,
            params.id,
            params.publicationId
          );
        })
      )
      .handle("retry", ({ params }) =>
        Effect.gen(function* () {
          return yield* articles.retry(
            yield* CurrentAuth,
            params.workspaceId,
            params.id,
            params.publicationId
          );
        })
      )
      .handle("reconcile", ({ params, payload }) =>
        Effect.gen(function* () {
          return yield* articles.reconcile(
            yield* CurrentAuth,
            params.workspaceId,
            params.id,
            params.publicationId,
            payload.remoteId
          );
        })
      );
  })
).pipe(Layer.provide(AuthenticationLive));

export const CmsConnectionHandlers = HttpApiBuilder.group(
  Api,
  "cmsConnections",
  Effect.fnUntraced(function* (handlers) {
    const articles = yield* ArticleService;
    return handlers
      .handle("list", ({ params }) =>
        Effect.gen(function* () {
          return yield* articles.connections(
            yield* CurrentAuth,
            params.workspaceId
          );
        })
      )
      .handle("connectWordPress", ({ params, payload }) =>
        Effect.gen(function* () {
          return yield* articles.connectWordPress(
            yield* CurrentAuth,
            params.workspaceId,
            payload
          );
        })
      )
      .handle("disconnect", ({ params }) =>
        Effect.gen(function* () {
          return yield* articles.disconnect(
            yield* CurrentAuth,
            params.workspaceId,
            params.id
          );
        })
      )
      .handle("beginWordPressCom", ({ params }) =>
        Effect.gen(function* () {
          return yield* articles.beginWordPressCom(
            yield* CurrentAuth,
            params.workspaceId
          );
        })
      )
      .handle("completeWordPressCom", ({ params, payload }) =>
        Effect.gen(function* () {
          return yield* articles.completeWordPressCom(
            yield* CurrentAuth,
            params.workspaceId,
            payload
          );
        })
      )
      .handle("beginAuthorization", ({ params, payload }) =>
        Effect.gen(function* () {
          return yield* articles.beginAuthorization(
            yield* CurrentAuth,
            params.workspaceId,
            params.provider,
            payload
          );
        })
      )
      .handle("completeAuthorization", ({ params, payload }) =>
        Effect.gen(function* () {
          return yield* articles.completeAuthorization(
            yield* CurrentAuth,
            params.workspaceId,
            params.provider,
            payload
          );
        })
      )
      .handle("destinationChoices", ({ params, query }) =>
        Effect.gen(function* () {
          return yield* articles.destinationChoices(
            yield* CurrentAuth,
            params.workspaceId,
            params.id,
            query
          );
        })
      )
      .handle("configureDestination", ({ params, payload }) =>
        Effect.gen(function* () {
          return yield* articles.configureDestination(
            yield* CurrentAuth,
            params.workspaceId,
            params.id,
            payload
          );
        })
      );
  })
).pipe(Layer.provide(AuthenticationLive));
