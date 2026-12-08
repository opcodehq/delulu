import { Schema } from "effect";
import { AgencyId, BillingAccountId, UserId } from "../kernel/ids";

export const BillingSubject = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("personal"),
    accountId: BillingAccountId,
    ownerUserId: UserId,
    agencyId: Schema.Null,
  }),
  Schema.Struct({
    kind: Schema.Literal("agency"),
    accountId: BillingAccountId,
    ownerUserId: Schema.Null,
    agencyId: AgencyId,
  }),
]);
export type BillingSubject = typeof BillingSubject.Type;

export const BillingAccountKind = Schema.Literals(["personal", "agency"]);
export const BillingAccountRole = Schema.Literals(["owner", "admin"]);
export const BillingAccountView = Schema.Struct({
  id: Schema.String,
  kind: BillingAccountKind,
  status: Schema.Literals(["active", "unfunded"]),
  agencyId: Schema.NullOr(Schema.String),
  ownerUserId: Schema.NullOr(Schema.String),
  role: BillingAccountRole,
});
export type BillingAccountView = typeof BillingAccountView.Type;
