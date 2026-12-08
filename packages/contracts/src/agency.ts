import {
  AgencyCreate,
  AgencyView,
  BrandPatch,
  BrandView,
} from "@delulu/core/domain/agency";
import { Schema } from "effect";
import { HttpApiEndpoint, HttpApiGroup, OpenApi } from "effect/http-api";
import {
  ConflictErrorResponse,
  ForbiddenErrorResponse,
  NotFoundErrorResponse,
  ValidationErrorResponse,
} from "./errors";
import { Authentication } from "./middleware";

const errors = [
  ConflictErrorResponse,
  ForbiddenErrorResponse,
  NotFoundErrorResponse,
  ValidationErrorResponse,
];
export const AgencyGroup = HttpApiGroup.make("agencies")
  .add(
    HttpApiEndpoint.get("list", "/", {
      success: Schema.Struct({ data: Schema.Array(AgencyView) }),
      error: errors,
    }),
    HttpApiEndpoint.post("create", "/", {
      payload: AgencyCreate,
      success: AgencyView,
      error: errors,
    }),
    HttpApiEndpoint.get("getBrand", "/:agencyId/brand", {
      params: { agencyId: Schema.String },
      success: BrandView,
      error: errors,
    }),
    HttpApiEndpoint.patch("patchBrand", "/:agencyId/brand", {
      params: { agencyId: Schema.String },
      payload: BrandPatch,
      success: BrandView,
      error: errors,
    })
  )
  .middleware(Authentication)
  .prefix("/v1/agencies")
  .annotate(OpenApi.Title, "Agency branding");
