import {
  AgencyCheckout,
  AgencyFundingView,
} from "@delulu/core/domain/agency-funding";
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
export const AgencyFundingGroup = HttpApiGroup.make("agencyFunding")
  .add(
    HttpApiEndpoint.get("list", "/", {
      success: Schema.Struct({
        data: Schema.Array(
          Schema.Struct({
            agencyId: Schema.String,
            accountId: Schema.String,
            name: Schema.String,
          })
        ),
      }),
      error: errors,
    }),
    HttpApiEndpoint.get("get", "/:agencyId", {
      params: { agencyId: Schema.String },
      success: AgencyFundingView,
      error: errors,
    }),
    HttpApiEndpoint.post("checkout", "/:agencyId/checkout", {
      params: { agencyId: Schema.String },
      payload: AgencyCheckout,
      success: Schema.Struct({ url: Schema.String, intentId: Schema.String }),
      error: errors,
    }),
    HttpApiEndpoint.post("resumeCheckout", "/:agencyId/checkout/resume", {
      params: { agencyId: Schema.String },
      success: Schema.Struct({ url: Schema.String, intentId: Schema.String }),
      error: errors,
    }),
    HttpApiEndpoint.post("portal", "/:agencyId/portal", {
      params: { agencyId: Schema.String },
      success: Schema.Struct({ url: Schema.String }),
      error: errors,
    })
  )
  .middleware(Authentication)
  .prefix("/v1/agency-billing")
  .annotate(OpenApi.Title, "Agency financial accounts");
