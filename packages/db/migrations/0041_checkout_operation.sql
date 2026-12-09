-- Persist the external attempt before contacting the provider. Unknown outcomes
-- retain the claim across crashes and expiry until a verified result is known.
ALTER TABLE billing_checkout_intents ADD COLUMN provider_operation_token uuid;
ALTER TABLE billing_checkout_intents ADD COLUMN provider_operation_started_at timestamptz;
ALTER TABLE billing_checkout_intents ADD CONSTRAINT checkout_provider_operation_complete CHECK (
  (provider_operation_token IS NULL) = (provider_operation_started_at IS NULL)
);
CREATE UNIQUE INDEX checkout_one_provider_operation_per_account
  ON billing_checkout_intents(billing_account_id) WHERE provider_operation_token IS NOT NULL;
