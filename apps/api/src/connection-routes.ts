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

const privateResponse = { headers: { "cache-control": "no-store" } };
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
        Effect.map((result) =>
          HttpServerResponse.jsonUnsafe(result, privateResponse)
        ),
        Effect.catch(() =>
          Effect.succeed(
            HttpServerResponse.jsonUnsafe(
              {
                error: {
                  code: "ConflictError",
                  message: "Invalid Facebook completion",
                },
              },
              { status: 400, ...privateResponse }
            )
          )
        )
      )
    );
    const destinationSelectionRoutes = (input: {
      readonly path: string;
      readonly label: string;
      readonly expired: string;
      readonly list: (input: {
        readonly state: string;
        readonly selectionId: string;
      }) => Effect.Effect<{ readonly targets: readonly unknown[] }, unknown>;
      readonly complete: typeof connections.completeLinkedIn;
    }) =>
      Effect.gen(function* () {
        yield* router.add(
          "GET",
          `/v1/connections/${input.path}/targets`,
          (request) => {
            const url = new URL(request.url, "http://localhost");
            const state = url.searchParams.get("state") ?? "";
            const selectionId = url.searchParams.get("selection") ?? "";
            return input.list({ state, selectionId }).pipe(
              Effect.map((targets) =>
                HttpServerResponse.jsonUnsafe(targets, privateResponse)
              ),
              Effect.catch(() =>
                Effect.succeed(
                  HttpServerResponse.jsonUnsafe(
                    {
                      error: {
                        code: "ConflictError",
                        message: input.expired,
                      },
                    },
                    { status: 400, ...privateResponse }
                  )
                )
              )
            );
          }
        );
        yield* router.add(
          "POST",
          `/v1/connections/${input.path}/complete`,
          (request) =>
            request.text.pipe(
              Effect.flatMap(
                Effect.fn(function* (raw: string) {
                  const body = yield* Schema.decodeUnknownEffect(
                    Schema.fromJsonString(
                      Schema.Struct({
                        state: Schema.String,
                        selectionId: Schema.String,
                        targetId: Schema.String,
                      })
                    )
                  )(raw);
                  return yield* input
                    .complete(body)
                    .pipe(Effect.tap(() => reconcileFromState(body.state)));
                })
              ),
              Effect.map((result) =>
                HttpServerResponse.jsonUnsafe(result, privateResponse)
              ),
              Effect.catch(() =>
                Effect.succeed(
                  HttpServerResponse.jsonUnsafe(
                    {
                      error: {
                        code: "ConflictError",
                        message: `Invalid ${input.label} completion`,
                      },
                    },
                    { status: 400, ...privateResponse }
                  )
                )
              )
            )
        );
      });
    yield* destinationSelectionRoutes({
      path: "facebook-page",
      label: "Facebook Page",
      expired: "Facebook Page selection expired",
      list: connections.listFacebookPages,
      complete: connections.completeFacebookPage,
    });
    yield* destinationSelectionRoutes({
      path: "linkedin",
      label: "LinkedIn",
      expired: "LinkedIn account selection expired",
      list: connections.listLinkedInTargets,
      complete: connections.completeLinkedIn,
    });
    yield* destinationSelectionRoutes({
      path: "google-business",
      label: "Business Profile",
      expired: "Business Profile location selection expired",
      list: connections.listGoogleBusinessLocations,
      complete: connections.completeGoogleBusiness,
    });
  })
);
