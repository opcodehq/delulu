import {
  AgencyCustomerAccessView,
  AgencyCustomerCreate,
  AgencyCustomerInvitationAccept,
  AgencyCustomerInvitationCreate,
  AgencyCustomerInvitationCreated,
  AgencyCustomerInvitationView,
  AgencyCustomerView,
  CustomerSelection,
} from "@delulu/core/domain/agency-customer";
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
const agency = { agencyId: Schema.String };
const access = { ...agency, accessId: Schema.String };
export const AgencyCustomersGroup = HttpApiGroup.make("agencyCustomers")
  .add(
    HttpApiEndpoint.get("list", "/:agencyId/customers", {
      params: agency,
      success: Schema.Struct({
        data: Schema.Array(AgencyCustomerView),
        billingStatus: AgencyCustomerView.fields.billingStatus,
      }),
      error: errors,
    }),
    HttpApiEndpoint.post("create", "/:agencyId/customers", {
      params: agency,
      payload: AgencyCustomerCreate,
      success: AgencyCustomerView,
      error: errors,
    }),
    HttpApiEndpoint.get("access", "/:agencyId/customer-access", {
      params: agency,
      success: Schema.Struct({ data: Schema.Array(AgencyCustomerAccessView) }),
      error: errors,
    }),
    HttpApiEndpoint.patch(
      "updateAccess",
      "/:agencyId/customer-access/:accessId",
      {
        params: access,
        payload: CustomerSelection,
        success: Schema.Struct({ updated: Schema.Literal(true) }),
        error: errors,
      }
    ),
    HttpApiEndpoint.delete(
      "revokeAccess",
      "/:agencyId/customer-access/:accessId",
      {
        params: access,
        success: Schema.Struct({ revoked: Schema.Literal(true) }),
        error: errors,
      }
    ),
    HttpApiEndpoint.get("invitations", "/:agencyId/customer-invitations", {
      params: agency,
      success: Schema.Struct({
        data: Schema.Array(AgencyCustomerInvitationView),
      }),
      error: errors,
    }),
    HttpApiEndpoint.post("invite", "/:agencyId/customer-invitations", {
      params: agency,
      payload: AgencyCustomerInvitationCreate,
      success: AgencyCustomerInvitationCreated,
      error: errors,
    }),
    HttpApiEndpoint.delete(
      "revokeInvitation",
      "/:agencyId/customer-invitations/:invitationId",
      {
        params: { ...agency, invitationId: Schema.String },
        success: Schema.Struct({ revoked: Schema.Literal(true) }),
        error: errors,
      }
    ),
    HttpApiEndpoint.post("accept", "/customer-invitations/accept", {
      payload: AgencyCustomerInvitationAccept,
      success: Schema.Struct({
        agencyId: Schema.String,
        accessId: Schema.String,
      }),
      error: errors,
    })
  )
  .middleware(Authentication)
  .prefix("/v1/agencies")
  .annotate(OpenApi.Title, "Agency customers and access");
