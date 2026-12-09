import { Schema } from "effect";
import { AgencyName } from "./agency";

export const CustomerAccessRole = Schema.Literals([
  "admin",
  "editor",
  "viewer",
  "approver",
]);
export const CustomerScope = Schema.Literals(["all", "selected"]);
export const CustomerSelection = Schema.Struct({
  role: CustomerAccessRole,
  scope: CustomerScope,
  workspaceIds: Schema.Array(Schema.String).check(Schema.isMaxLength(100)),
});
export const AgencyCustomerCreate = Schema.Struct({
  name: AgencyName,
  idempotencyKey: Schema.String.check(
    Schema.isMinLength(1),
    Schema.isMaxLength(100)
  ),
  grantCreatorAccess: Schema.Boolean,
});
export const AgencyCustomerView = Schema.Struct({
  id: Schema.String,
  agencyId: Schema.String,
  name: Schema.String,
  billingAccountId: Schema.String,
  billingStatus: Schema.Literals(["active", "unfunded"]),
});
export type AgencyCustomerView = typeof AgencyCustomerView.Type;
export const AgencyCustomerInvitationCreate = Schema.Struct({
  ...CustomerSelection.fields,
  email: Schema.String.check(
    Schema.isPattern(/^[^\s@]+@[^\s@]+\.[^\s@]+$/),
    Schema.isMaxLength(254)
  ),
});
export const AgencyCustomerAccessView = Schema.Struct({
  id: Schema.String,
  userId: Schema.String,
  displayName: Schema.String,
  role: CustomerAccessRole,
  scope: CustomerScope,
  workspaceIds: Schema.Array(Schema.String),
  revokedAt: Schema.NullOr(Schema.String),
});
export type AgencyCustomerAccessView = typeof AgencyCustomerAccessView.Type;
export const AgencyCustomerInvitationView = Schema.Struct({
  id: Schema.String,
  email: Schema.String,
  role: CustomerAccessRole,
  scope: CustomerScope,
  workspaceIds: Schema.Array(Schema.String),
  expiresAt: Schema.String,
  revokedAt: Schema.NullOr(Schema.String),
  acceptedAt: Schema.NullOr(Schema.String),
});
export type AgencyCustomerInvitationView =
  typeof AgencyCustomerInvitationView.Type;
export const AgencyCustomerInvitationCreated = Schema.Struct({
  invitation: AgencyCustomerInvitationView,
  token: Schema.String,
});
export type AgencyCustomerInvitationCreated =
  typeof AgencyCustomerInvitationCreated.Type;
export const AgencyCustomerInvitationAccept = Schema.Struct({
  token: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/)),
});
