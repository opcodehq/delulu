import type { UserId, WorkspaceId } from "@delulu/core";
import {
  AuthConfig,
  blueskyMetadata,
  ConnectionStateService,
  ConnectionsService,
  SetupService,
  type VerifiedConnectionState,
} from "@delulu/services";
import { Effect, Schema } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";

export const ConnectionRoutes = HttpRouter.use((router) =>
  Effect.gen(function* () {
    const connections = yield* ConnectionsService;
    const connectionStates = yield* ConnectionStateService;
    const setup = yield* SetupService;
    const config = yield* AuthConfig;

    const reconcile = (verified: VerifiedConnectionState) =>
      Effect.gen(function* () {
        if (!verified.principal.startsWith("u:")) {
          return;
        }
        yield* setup.status(
          verified.workspaceId as WorkspaceId,
          verified.principal.slice(2) as UserId
        );
      }).pipe(
        Effect.catchCause(() =>
          Effect.logError("Connection setup reconciliation failed")
        )
      );
    const reconcileFromState = (state: string) =>
      connectionStates
        .verify(state)
        .pipe(Effect.flatMap(reconcile), Effect.ignore);
    yield* router.add("GET", "/oauth/bluesky-client.json", () =>
      Effect.try({
        try: () => HttpServerResponse.jsonUnsafe(blueskyMetadata()),
        catch: () => HttpServerResponse.empty({ status: 503 }),
      }).pipe(Effect.catch((response) => Effect.succeed(response)))
    );
    yield* router.add(
      "GET",
      "/v1/connections/callback/:platform",
      (request) => {
        const url = new URL(request.url, "http://localhost");
        const platform = url.pathname.split("/").at(-1) ?? "";
        const state = url.searchParams.get("state") ?? "";
        return connections
          .handleCallback({
            platform,
            issuer: url.searchParams.get("iss"),
            state,
            code: url.searchParams.get("code"),
            error: url.searchParams.get("error"),
            errorReason: url.searchParams.get("error_reason"),
          })
          .pipe(
            Effect.tap(({ verified }) => reconcile(verified)),
            Effect.map(({ response }) => HttpServerResponse.fromWeb(response)),
            Effect.catch((error) =>
              Effect.succeed(
                HttpServerResponse.redirect(
                  `${config.appBaseUrl}/connection-result?error=${
                    error._tag === "NotFoundError"
                      ? "platform_not_found"
                      : "invalid_state"
                  }`
                )
              )
            )
          );
      }
    );
    yield* router.add("POST", "/v1/connections/facebook/complete", (request) =>
      request.text.pipe(
        Effect.flatMap(
          Effect.fn(function* (raw: string) {
            const input = yield* Schema.decodeUnknownEffect(
              Schema.fromJsonString(
                Schema.Struct({
                  state: Schema.String,
                  code: Schema.String,
                  pageId: Schema.String,
                  pageName: Schema.String,
                })
              )
            )(raw);
            return yield* connections
              .completeFacebook(input)
              .pipe(Effect.tap(() => reconcileFromState(input.state)));
          })
        ),
        Effect.map((result) => HttpServerResponse.jsonUnsafe(result)),
        Effect.catch(() =>
          Effect.succeed(
            HttpServerResponse.jsonUnsafe(
              {
                error: {
                  code: "ConflictError",
                  message: "Invalid Facebook completion",
                },
              },
              { status: 400 }
            )
          )
        )
      )
    );
    yield* router.add("GET", "/v1/connections/linkedin/targets", (request) => {
      const url = new URL(request.url, "http://localhost");
      const state = url.searchParams.get("state") ?? "";
      const selectionId = url.searchParams.get("selection") ?? "";
      return connections.listLinkedInTargets({ state, selectionId }).pipe(
        Effect.map((targets) => HttpServerResponse.jsonUnsafe({ targets })),
        Effect.catch(() =>
          Effect.succeed(
            HttpServerResponse.jsonUnsafe(
              {
                error: {
                  code: "ConflictError",
                  message: "LinkedIn account selection expired",
                },
              },
              { status: 400 }
            )
          )
        )
      );
    });
    yield* router.add("POST", "/v1/connections/linkedin/complete", (request) =>
      request.text.pipe(
        Effect.flatMap(
          Effect.fn(function* (raw: string) {
            const input = yield* Schema.decodeUnknownEffect(
              Schema.fromJsonString(
                Schema.Struct({
                  state: Schema.String,
                  selectionId: Schema.String,
                  targetId: Schema.String,
                })
              )
            )(raw);
            return yield* connections
              .completeLinkedIn(input)
              .pipe(Effect.tap(() => reconcileFromState(input.state)));
          })
        ),
        Effect.map((result) => HttpServerResponse.jsonUnsafe(result)),
        Effect.catch(() =>
          Effect.succeed(
            HttpServerResponse.jsonUnsafe(
              {
                error: {
                  code: "ConflictError",
                  message: "Invalid LinkedIn completion",
                },
              },
              { status: 400 }
            )
          )
        )
      )
    );
  })
);
