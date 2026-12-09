import { Schema } from "effect";
import { BillingWebhookEvent } from "./billing";

const withAccount = <Fields extends Schema.Struct.Fields>(
  member: Schema.Struct<Fields>
) => {
  const { billingOwnerUserId: _owner, ...fields } = member.fields;
  return Schema.Struct({
    ...fields,
    billingAccountId: Schema.NullOr(Schema.String),
    checkoutIntentId: Schema.NullOr(Schema.String),
    claimedOwnerUserId: Schema.NullOr(Schema.String),
    providerProductId: Schema.NullOr(Schema.String),
  });
};

/** Account events reuse provider facts while removing the personal-user payer. */
export const AccountBillingWebhookEvent = Schema.Union([
  withAccount(BillingWebhookEvent.members[0]),
  withAccount(BillingWebhookEvent.members[1]),
  withAccount(BillingWebhookEvent.members[2]),
  withAccount(BillingWebhookEvent.members[3]),
]);
export type AccountBillingWebhookEvent = typeof AccountBillingWebhookEvent.Type;
