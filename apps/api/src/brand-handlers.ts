import { Api, NotFoundErrorResponse } from "@delulu/contracts";
import { CurrentAuth } from "@delulu/core";
import { BrandPresentation } from "@delulu/core/domain/brand";
import { BrandService } from "@delulu/services";
import { Effect, Layer, Schema } from "effect";
import { HttpServerResponse } from "effect/http";
import { HttpApiBuilder } from "effect/http-api";
import { AuthenticationLive } from "./auth-middleware";

const noStore = { headers: { "cache-control": "no-store" } };
const publicResponse = HttpServerResponse.schemaJson(BrandPresentation);
const workspaceResponse = HttpServerResponse.schemaJson(
  Schema.NullOr(BrandPresentation)
);
const missingResponse = HttpServerResponse.schemaJson(NotFoundErrorResponse);

export const PublicBrandHandlers = HttpApiBuilder.group(
  Api,
  "publicBrands",
  Effect.fnUntraced(function* (handlers) {
    const brands = yield* BrandService;
    return handlers.handle("get", ({ params }) =>
      brands.public(params.slug).pipe(
        Effect.flatMap((brand) =>
          publicResponse(brand, noStore).pipe(Effect.orDie)
        ),
        Effect.catchTag("NotFoundError", (error) =>
          missingResponse(error, { ...noStore, status: 404 }).pipe(Effect.orDie)
        )
      )
    );
  })
);
export const WorkspaceBrandHandlers = HttpApiBuilder.group(
  Api,
  "workspaceBrands",
  Effect.fnUntraced(function* (handlers) {
    const brands = yield* BrandService;
    return handlers.handle("get", ({ params }) =>
      Effect.gen(function* () {
        const brand = yield* brands.forWorkspace(
          yield* CurrentAuth,
          params.workspaceId
        );
        return yield* workspaceResponse(brand, noStore).pipe(Effect.orDie);
      })
    );
  })
).pipe(Layer.provide(AuthenticationLive));
