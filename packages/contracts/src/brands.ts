import { BrandPresentation } from "@delulu/core/domain/brand";
import { Schema } from "effect";
import { HttpApiEndpoint, HttpApiGroup } from "effect/http-api";
import { ForbiddenErrorResponse, NotFoundErrorResponse } from "./errors";
import { Authentication } from "./middleware";

export const PublicBrandsGroup = HttpApiGroup.make("publicBrands").add(
  HttpApiEndpoint.get("get", "/v1/brands/:slug", {
    params: { slug: Schema.String },
    success: BrandPresentation,
    error: NotFoundErrorResponse,
  })
);
export const WorkspaceBrandsGroup = HttpApiGroup.make("workspaceBrands")
  .add(
    HttpApiEndpoint.get("get", "/v1/workspaces/:workspaceId/brand", {
      params: { workspaceId: Schema.String },
      success: Schema.NullOr(BrandPresentation),
      error: ForbiddenErrorResponse,
    })
  )
  .middleware(Authentication);
