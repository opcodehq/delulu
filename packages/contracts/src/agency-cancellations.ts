import { Schema } from "effect";
import { HttpApiEndpoint, HttpApiGroup, OpenApi } from "effect/http-api";
import { CancellationReason, CancellationResponse } from "./billing";
import {
  BillingDisabledResponse,
  ConflictErrorResponse,
  ForbiddenErrorResponse,
  NotFoundErrorResponse,
  ValidationErrorResponse,
} from "./errors";
import { Authentication } from "./middleware";

const AgencyPath = { agencyId: Schema.String };
const ResourcePath = { agencyId: Schema.String, id: Schema.String };
const billingErrors = [
  ForbiddenErrorResponse,
  NotFoundErrorResponse,
  ConflictErrorResponse,
  ValidationErrorResponse,
  BillingDisabledResponse,
];
export const AgencyCancellationsGroup = HttpApiGroup.make("agencyCancellations")
  .add(
    HttpApiEndpoint.get("cancellation", "/cancellation", {
      params: AgencyPath,
      success: CancellationResponse,
      error: billingErrors,
    }),
    HttpApiEndpoint.post("startCancellation", "/cancellation/start", {
      params: AgencyPath,
      payload: Schema.Struct({
        reason: CancellationReason,
        comment: Schema.optional(Schema.String),
      }),
      success: CancellationResponse,
      error: billingErrors,
    }),
    HttpApiEndpoint.post(
      "acceptCancellationOffer",
      "/cancellation/:id/accept-offer",
      {
        params: ResourcePath,
        success: CancellationResponse,
        error: billingErrors,
      }
    ),
    HttpApiEndpoint.post("scheduleCancellation", "/cancellation/:id/schedule", {
      params: ResourcePath,
      payload: Schema.Struct({ confirmation: Schema.String }),
      success: CancellationResponse,
      error: billingErrors,
    }),
    HttpApiEndpoint.post(
      "reactivateCancellation",
      "/cancellation/:id/reactivate",
      {
        params: ResourcePath,
        success: CancellationResponse,
        error: billingErrors,
      }
    ),
    HttpApiEndpoint.post("abandonCancellation", "/cancellation/:id/abandon", {
      params: ResourcePath,
      success: CancellationResponse,
      error: billingErrors,
    })
  )
  .middleware(Authentication)
  .prefix("/v1/agencies/:agencyId/billing")
  .annotate(OpenApi.Title, "Agency subscription retention");
