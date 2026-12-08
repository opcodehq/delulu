import { BillingAccountView } from "@delulu/core/domain/billing-account";
import { Schema } from "effect";
import { HttpApiEndpoint, HttpApiGroup, OpenApi } from "effect/http-api";
import { ForbiddenErrorResponse, NotFoundErrorResponse } from "./errors";
import { Authentication } from "./middleware";

export const BillingAccountsGroup = HttpApiGroup.make("billingAccounts")
  .add(
    HttpApiEndpoint.get("personal", "/v1/billing-accounts/personal", {
      success: BillingAccountView,
      error: [ForbiddenErrorResponse, NotFoundErrorResponse],
    }),
    HttpApiEndpoint.get("agency", "/v1/agencies/:agencyId/billing-account", {
      params: { agencyId: Schema.String },
      success: BillingAccountView,
      error: [ForbiddenErrorResponse, NotFoundErrorResponse],
    })
  )
  .middleware(Authentication)
  .annotate(OpenApi.Title, "Billing account ownership");
