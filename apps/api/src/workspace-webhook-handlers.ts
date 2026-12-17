import {
  Api,
  AttemptPage,
  CompletionPage,
  ReplayReceipt,
  UnauthorizedError,
} from "@delulu/contracts";
import { CurrentAuth } from "@delulu/core";
import {
  listCompletionAttempts,
  listCompletionEvents,
  replayCompletion,
  WorkspaceAccessService,
} from "@delulu/services";
import { Effect, Layer, Redacted } from "effect";
import { HttpServerResponse } from "effect/http";
import { HttpApiBuilder, HttpApiSecurity } from "effect/http-api";
import { AuthenticationLive, makeBearerVerifier } from "./auth-middleware";

const noStore = { headers: { "cache-control": "no-store" } };
const events = HttpServerResponse.schemaJson(CompletionPage);
const attempts = HttpServerResponse.schemaJson(AttemptPage);
const replay = HttpServerResponse.schemaJson(ReplayReceipt);
export const WorkspaceWebhookHandlers = HttpApiBuilder.group(
  Api,
  "workspaceWebhooks",
  Effect.fnUntraced(function* (handlers) {
    const access = yield* WorkspaceAccessService;
    const verify = yield* makeBearerVerifier;
    const authorize = Effect.fnUntraced(function* (
      workspaceId: string,
      scope: "webhooks:read" | "webhooks:write",
      refresh = false
    ) {
      const initial = yield* CurrentAuth;
      const auth = refresh
        ? (yield* verify(
            Redacted.value(
              yield* HttpApiBuilder.securityDecode(HttpApiSecurity.bearer)
            )
          )).auth
        : initial;
      if (
        auth.userId !== initial.userId ||
        auth.apiKeyId !== initial.apiKeyId
      ) {
        return yield* new UnauthorizedError({ message: "Credential changed" });
      }
      yield* access.require({ workspaceId, scope, auth });
    });
    return handlers
      .handle("events", ({ params, query }) =>
        Effect.gen(function* () {
          yield* authorize(params.workspaceId, "webhooks:read");
          const page = yield* listCompletionEvents(params, query.cursor);
          yield* authorize(params.workspaceId, "webhooks:read", true);
          return yield* events(page, noStore).pipe(Effect.orDie);
        })
      )
      .handle("attempts", ({ params, query }) =>
        Effect.gen(function* () {
          yield* authorize(params.workspaceId, "webhooks:read");
          const page = yield* listCompletionAttempts(params, query.cursor);
          yield* authorize(params.workspaceId, "webhooks:read", true);
          return yield* attempts(page, noStore).pipe(Effect.orDie);
        })
      )
      .handle("replay", ({ params, payload }) =>
        Effect.gen(function* () {
          yield* authorize(params.workspaceId, "webhooks:write");
          return yield* replay(
            yield* replayCompletion(
              params,
              payload.attemptId,
              authorize(params.workspaceId, "webhooks:write", true)
            ),
            noStore
          ).pipe(Effect.orDie);
        })
      );
  })
).pipe(Layer.provide(AuthenticationLive));
