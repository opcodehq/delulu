import { Schema } from "effect";
import { PooledUsage } from "./billing";
import { BrandPresentation } from "./brand";

export const AgencyCheckout = Schema.Struct({
  plan: Schema.Literal("VIBE"),
  interval: Schema.Literals(["MONTHLY", "YEARLY"]),
  currency: Schema.Literals(["USD", "INR"]),
  idempotencyKey: Schema.String.check(
    Schema.isMinLength(1),
    Schema.isMaxLength(100)
  ),
  purpose: Schema.optional(
    Schema.Literals(["purchase", "recovery", "fresh_start"])
  ),
  acknowledgeDataDeletion: Schema.optional(Schema.Boolean),
});
export const AgencyFundingView = Schema.Struct({
  accountId: Schema.String,
  brand: Schema.optional(Schema.NullOr(BrandPresentation)),
  agencyId: Schema.String,
  status: Schema.Literals(["active", "unfunded", "suspended"]),
  plan: Schema.NullOr(Schema.String),
  currentPeriodEnd: Schema.NullOr(Schema.String),
  cancelAtPeriodEnd: Schema.Boolean,
  usage: PooledUsage,
  capacity: Schema.Struct({
    customers: Schema.Number,
    members: Schema.Number,
    customersUsed: Schema.Number,
    membersUsed: Schema.Number,
  }),
  checkoutPending: Schema.Boolean,
  reconciliationPending: Schema.Boolean,
  freshStartRequired: Schema.Boolean,
  operationPending: Schema.Boolean,
  purgeInProgress: Schema.Boolean,
});
export type AgencyFundingView = typeof AgencyFundingView.Type;
