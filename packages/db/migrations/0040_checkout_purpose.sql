ALTER TABLE cancellation_requests ADD CONSTRAINT cancellation_requests_id_account_key UNIQUE(id, billing_account_id);
ALTER TABLE billing_checkout_intents ADD COLUMN purpose text NOT NULL DEFAULT 'purchase' CHECK (purpose IN ('purchase', 'recovery', 'fresh_start'));
ALTER TABLE billing_checkout_intents ADD COLUMN fresh_start_cancellation_id text;
ALTER TABLE billing_checkout_intents ADD COLUMN fresh_start_acknowledged_at timestamptz;
ALTER TABLE billing_checkout_intents ADD CONSTRAINT checkout_fresh_start_account_fk FOREIGN KEY(fresh_start_cancellation_id, billing_account_id) REFERENCES cancellation_requests(id, billing_account_id);
ALTER TABLE billing_checkout_intents ADD CONSTRAINT checkout_fresh_start_acknowledgement CHECK (
  (purpose = 'fresh_start' AND fresh_start_cancellation_id IS NOT NULL AND fresh_start_acknowledged_at IS NOT NULL)
  OR (purpose <> 'fresh_start' AND fresh_start_cancellation_id IS NULL AND fresh_start_acknowledged_at IS NULL)
);

CREATE FUNCTION preserve_checkout_intent_identity() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF ROW(NEW.billing_account_id, NEW.requested_by_user_id, NEW.idempotency_key, NEW.plan, NEW.billing_interval, NEW.currency, NEW.purpose, NEW.fresh_start_cancellation_id, NEW.fresh_start_acknowledged_at, NEW.created_at)
    IS DISTINCT FROM ROW(OLD.billing_account_id, OLD.requested_by_user_id, OLD.idempotency_key, OLD.plan, OLD.billing_interval, OLD.currency, OLD.purpose, OLD.fresh_start_cancellation_id, OLD.fresh_start_acknowledged_at, OLD.created_at) THEN
    RAISE EXCEPTION 'Checkout intent ownership and purchase identity are immutable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER checkout_intents_preserve_identity BEFORE UPDATE ON billing_checkout_intents FOR EACH ROW EXECUTE FUNCTION preserve_checkout_intent_identity();
