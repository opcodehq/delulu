-- deployment-safe-contract: Backfill account ownership before enforcing it; legacy personal writes retain mapping triggers while agency activation waits for the complete account quota and recovery cutover.
ALTER TABLE subscriptions ADD COLUMN billing_account_id text REFERENCES billing_accounts(id) ON DELETE RESTRICT;
ALTER TABLE transactions ADD COLUMN billing_account_id text REFERENCES billing_accounts(id) ON DELETE RESTRICT;
ALTER TABLE quota_reservations ADD COLUMN billing_account_id text REFERENCES billing_accounts(id) ON DELETE RESTRICT;
ALTER TABLE cancellation_requests ADD COLUMN billing_account_id text REFERENCES billing_accounts(id) ON DELETE RESTRICT;
ALTER TABLE workspace_file_deletions ADD COLUMN billing_account_id text REFERENCES billing_accounts(id) ON DELETE RESTRICT;

-- A legacy user may have financial records before their first workspace.
-- Provision that personal identity before backfilling authoritative ownership.
SELECT ensure_personal_billing_account(owner_id) FROM (
  SELECT billing_owner_user_id AS owner_id FROM subscriptions
  UNION SELECT billing_owner_user_id FROM transactions
  UNION SELECT billing_owner_user_id FROM quota_reservations
  UNION SELECT billing_owner_user_id FROM cancellation_requests
  UNION SELECT billing_owner_user_id FROM workspace_file_deletions
) owners WHERE owner_id IS NOT NULL;

UPDATE subscriptions r SET billing_account_id = a.id FROM billing_accounts a WHERE a.kind = 'personal' AND a.owner_user_id = r.billing_owner_user_id;
UPDATE transactions r SET billing_account_id = a.id FROM billing_accounts a WHERE a.kind = 'personal' AND a.owner_user_id = r.billing_owner_user_id;
UPDATE quota_reservations r SET billing_account_id = a.id FROM billing_accounts a WHERE a.kind = 'personal' AND a.owner_user_id = r.billing_owner_user_id;
UPDATE cancellation_requests r SET billing_account_id = a.id FROM billing_accounts a WHERE a.kind = 'personal' AND a.owner_user_id = r.billing_owner_user_id;
UPDATE workspace_file_deletions r SET billing_account_id = a.id FROM billing_accounts a WHERE a.kind = 'personal' AND a.owner_user_id = r.billing_owner_user_id;

ALTER TABLE subscriptions ALTER COLUMN billing_account_id SET NOT NULL, ALTER COLUMN billing_owner_user_id DROP NOT NULL;
ALTER TABLE transactions ALTER COLUMN billing_account_id SET NOT NULL, ALTER COLUMN billing_owner_user_id DROP NOT NULL;
ALTER TABLE quota_reservations ALTER COLUMN billing_account_id SET NOT NULL, ALTER COLUMN billing_owner_user_id DROP NOT NULL;
ALTER TABLE cancellation_requests ALTER COLUMN billing_account_id SET NOT NULL, ALTER COLUMN billing_owner_user_id DROP NOT NULL;
ALTER TABLE workspace_file_deletions ALTER COLUMN billing_account_id SET NOT NULL, ALTER COLUMN billing_owner_user_id DROP NOT NULL;

CREATE UNIQUE INDEX subscriptions_billing_account_unique ON subscriptions(billing_account_id);
CREATE INDEX transactions_billing_account_idx ON transactions(billing_account_id, created_at DESC);
CREATE INDEX quota_reservations_account_pending_idx ON quota_reservations(billing_account_id, resource, expires_at) WHERE status = 'pending';
ALTER TABLE quota_reservations DROP CONSTRAINT quota_reservations_idempotency_key_key;
ALTER TABLE quota_reservations ADD CONSTRAINT quota_reservations_account_request_unique UNIQUE(billing_account_id, idempotency_key);
ALTER TABLE quota_reservations ADD COLUMN billing_period_start timestamptz;
ALTER TABLE quota_reservations ADD COLUMN hold_until_settled boolean NOT NULL DEFAULT false;
ALTER TABLE posts ADD COLUMN creation_fingerprint text CHECK (creation_fingerprint IS NULL OR creation_fingerprint ~ '^[a-f0-9]{64}$');
DROP INDEX cancellation_requests_one_active_owner_idx;
DROP INDEX cancellation_requests_one_offer_owner_idx;
CREATE UNIQUE INDEX cancellation_requests_one_active_account_idx ON cancellation_requests(billing_account_id)
  WHERE status IN ('open', 'call_booked', 'offer_accepted', 'scheduled', 'effective', 'deleting');
CREATE UNIQUE INDEX cancellation_requests_one_offer_account_idx ON cancellation_requests(billing_account_id) WHERE save_offer_accepted = true;

CREATE FUNCTION bind_billing_resource_account() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE account_kind text; account_owner text; workspace_account text;
BEGIN
  IF NEW.billing_account_id IS NULL THEN
    IF NEW.billing_owner_user_id IS NULL THEN
      RAISE EXCEPTION 'A billing account is required' USING ERRCODE = '23514';
    END IF;
    NEW.billing_account_id = ensure_personal_billing_account(NEW.billing_owner_user_id);
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.billing_account_id IS DISTINCT FROM OLD.billing_account_id THEN
    RAISE EXCEPTION 'A financial record cannot change billing accounts' USING ERRCODE = '23514';
  END IF;
  SELECT kind, owner_user_id INTO account_kind, account_owner FROM billing_accounts WHERE id = NEW.billing_account_id;
  IF account_kind IS NULL OR (account_kind = 'personal' AND account_owner IS DISTINCT FROM NEW.billing_owner_user_id)
    OR (account_kind = 'agency' AND NEW.billing_owner_user_id IS NOT NULL) THEN
    RAISE EXCEPTION 'Financial record ownership must match its billing account' USING ERRCODE = '23514';
  END IF;
  IF TG_TABLE_NAME = 'quota_reservations' THEN
    SELECT billing_account_id INTO workspace_account FROM workspaces WHERE id = NEW.workspace_id;
    IF workspace_account IS DISTINCT FROM NEW.billing_account_id THEN
      RAISE EXCEPTION 'A reservation must belong to its workspace billing account' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER subscriptions_bind_billing_account BEFORE INSERT OR UPDATE OF billing_account_id, billing_owner_user_id ON subscriptions FOR EACH ROW EXECUTE FUNCTION bind_billing_resource_account();
CREATE TRIGGER transactions_bind_billing_account BEFORE INSERT OR UPDATE OF billing_account_id, billing_owner_user_id ON transactions FOR EACH ROW EXECUTE FUNCTION bind_billing_resource_account();
CREATE TRIGGER quota_reservations_bind_billing_account BEFORE INSERT OR UPDATE OF billing_account_id, billing_owner_user_id, workspace_id ON quota_reservations FOR EACH ROW EXECUTE FUNCTION bind_billing_resource_account();
CREATE TRIGGER cancellation_requests_bind_billing_account BEFORE INSERT OR UPDATE OF billing_account_id, billing_owner_user_id ON cancellation_requests FOR EACH ROW EXECUTE FUNCTION bind_billing_resource_account();
CREATE TRIGGER workspace_file_deletions_bind_billing_account BEFORE INSERT OR UPDATE OF billing_account_id, billing_owner_user_id ON workspace_file_deletions FOR EACH ROW EXECUTE FUNCTION bind_billing_resource_account();

CREATE TABLE billing_checkout_intents (
  id text PRIMARY KEY,
  billing_account_id text NOT NULL REFERENCES billing_accounts(id) ON DELETE RESTRICT,
  requested_by_user_id text NOT NULL REFERENCES users(id),
  idempotency_key text NOT NULL,
  plan text NOT NULL CHECK (plan IN ('ECHO', 'VIBE')),
  billing_interval text NOT NULL CHECK (billing_interval IN ('MONTHLY', 'YEARLY')),
  currency text NOT NULL CHECK (currency IN ('USD', 'INR')),
  provider_session_id text UNIQUE,
  provider_subscription_id text,
  checkout_url text,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'ready', 'completed', 'expired')),
  expires_at timestamptz NOT NULL DEFAULT (now() + interval '1 day'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(billing_account_id, idempotency_key),
  UNIQUE(id, billing_account_id)
);
CREATE TABLE billing_provider_accounts (
  billing_account_id text PRIMARY KEY REFERENCES billing_accounts(id) ON DELETE RESTRICT,
  provider_customer_id text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE subscriptions ADD COLUMN checkout_intent_id text;
ALTER TABLE subscriptions ADD CONSTRAINT subscriptions_checkout_account_fk
  FOREIGN KEY(checkout_intent_id, billing_account_id) REFERENCES billing_checkout_intents(id, billing_account_id);
CREATE UNIQUE INDEX subscriptions_provider_subscription_unique ON subscriptions(provider_subscription_id) WHERE provider_subscription_id IS NOT NULL;
CREATE TRIGGER billing_checkout_intents_updated_at BEFORE UPDATE ON billing_checkout_intents FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- Accepted provider money that cannot safely activate access needs a durable
-- financial resolution, including payments arriving after a purge claim.
CREATE TABLE billing_payment_reconciliation (
  provider_event_id text PRIMARY KEY,
  billing_account_id text REFERENCES billing_accounts(id) ON DELETE RESTRICT,
  reason text NOT NULL,
  provider_subscription_id text,
  provider_customer_id text,
  payload jsonb NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved')),
  resolution text,
  created_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz
);
CREATE INDEX billing_payment_reconciliation_account_idx ON billing_payment_reconciliation(billing_account_id, status, created_at DESC);
