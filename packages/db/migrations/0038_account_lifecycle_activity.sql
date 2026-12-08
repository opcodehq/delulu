-- deployment-safe-contract: Account activity is backfilled before requiring the new field; cancellation claims are additive and nullable for existing requests.
ALTER TABLE billing_accounts ADD COLUMN last_active_at timestamptz;
UPDATE billing_accounts a SET last_active_at = COALESCE(u.last_active_at, a.created_at)
FROM (SELECT b.id, p.last_active_at FROM billing_accounts b LEFT JOIN users p ON p.id = b.owner_user_id) u
WHERE u.id = a.id;
ALTER TABLE billing_accounts ALTER COLUMN last_active_at SET DEFAULT now(), ALTER COLUMN last_active_at SET NOT NULL;

ALTER TABLE cancellation_requests ADD COLUMN provider_operation text CHECK (provider_operation IN ('offer', 'schedule', 'reactivate'));
ALTER TABLE cancellation_requests ADD COLUMN operation_token uuid;
ALTER TABLE cancellation_requests ADD COLUMN operation_started_at timestamptz;
ALTER TABLE cancellation_requests ADD CONSTRAINT cancellation_operation_claim_complete CHECK (
  (provider_operation IS NULL AND operation_token IS NULL AND operation_started_at IS NULL)
  OR (provider_operation IS NOT NULL AND operation_token IS NOT NULL AND operation_started_at IS NOT NULL)
);
CREATE INDEX cancellation_operations_account_idx ON cancellation_requests(billing_account_id) WHERE provider_operation IS NOT NULL;
