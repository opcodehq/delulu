import {
  Api,
  AttemptPage,
  CompletionPage,
  ReplayReceipt,
} from "@delulu/contracts";
import { CurrentAuth } from "@delulu/core";
import {
  listCompletionAttempts,
  listCompletionEvents,
  replayCompletion,
  WorkspaceAccessService,
} from "@delulu/services";
import { Effect, Layer } from "effect";
import { HttpServerResponse } from "effect/http";
import { HttpApiBuilder } from "effect/http-api";
import { AuthenticationLive } from "./auth-middleware";

const noStore = { headers: { "cache-control": "no-store" } };
const events = HttpServerResponse.schemaJson(CompletionPage);
const attempts = HttpServerResponse.schemaJson(AttemptPage);
const replay = HttpServerResponse.schemaJson(ReplayReceipt);
export const WorkspaceWebhookHandlers = HttpApiBuilder.group(
  Api,
  "workspaceWebhooks",
  Effect.fnUntraced(function* (handlers) {
    const access = yield* WorkspaceAccessService;
    const authorize = Effect.fnUntraced(function* (
      workspaceId: string,
      scope: "webhooks:read" | "webhooks:write"
    ) {
      yield* access.require({ workspaceId, scope, auth: yield* CurrentAuth });
    });
    return handlers
      .handle("events", ({ params, query }) =>
        Effect.gen(function* () {
          yield* authorize(params.workspaceId, "webhooks:read");
          return yield* events(
            yield* listCompletionEvents(params, query.cursor),
            noStore
          ).pipe(Effect.orDie);
        })
      )
      .handle("attempts", ({ params, query }) =>
        Effect.gen(function* () {
          yield* authorize(params.workspaceId, "webhooks:read");
          return yield* attempts(
            yield* listCompletionAttempts(params, query.cursor),
            noStore
          ).pipe(Effect.orDie);
        })
      )
      .handle("replay", ({ params, payload }) =>
        Effect.gen(function* () {
          yield* authorize(params.workspaceId, "webhooks:write");
          return yield* replay(
            yield* replayCompletion(params, payload.attemptId),
            noStore
          ).pipe(Effect.orDie);
        })
      );
  })
).pipe(Layer.provide(AuthenticationLive));
