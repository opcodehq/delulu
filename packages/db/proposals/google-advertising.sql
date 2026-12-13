-- Private integration candidate. Leave unnumbered until the deployed journals
-- and the previous advertising schema have been reconciled.
CREATE TABLE google_ad_apps (
  workspace_id text PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
  revision_id uuid UNIQUE NOT NULL,
  encrypted_app text NOT NULL
);

CREATE TABLE google_ad_attempts (
  id uuid PRIMARY KEY,
  workspace_id text NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  revision_id uuid NOT NULL,
  state_hash text UNIQUE NOT NULL,
  proof_hash text NOT NULL,
  expires_at timestamptz NOT NULL DEFAULT clock_timestamp() + interval '10 minutes',
  phase text NOT NULL DEFAULT 'pending'
    CHECK (phase IN ('pending','issuing','uncertain','selecting','completed','cancelled','expired')),
  claimed_at timestamptz,
  encrypted_payload text,
  grant_id uuid UNIQUE,
  customer_id text,
  login_customer_id text,
  CHECK ((phase IN ('pending','selecting')) = (encrypted_payload IS NOT NULL)),
  CHECK ((phase='completed') = (grant_id IS NOT NULL)),
  CHECK ((phase='completed') = (customer_id IS NOT NULL)),
  CHECK (login_customer_id IS NULL OR (phase='completed' AND login_customer_id<>customer_id))
);
CREATE INDEX google_ad_pending_expiry ON google_ad_attempts(expires_at)
  WHERE phase IN ('pending','issuing','selecting');
CREATE INDEX google_ad_attempt_workspace ON google_ad_attempts(workspace_id);

-- One explicit customer/login route per saved account. Changing the route
-- requires a new consent and a deliberate disconnect of the old grant.
CREATE TABLE google_ad_accounts (
  workspace_id text NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  customer_id text NOT NULL CHECK (customer_id ~ '^[1-9][0-9]{0,18}$'),
  login_customer_id text CHECK (login_customer_id ~ '^[1-9][0-9]{0,18}$' AND login_customer_id<>customer_id),
  grant_id uuid NOT NULL UNIQUE,
  revision_id uuid NOT NULL,
  name text,
  currency text NOT NULL,
  time_zone text NOT NULL,
  test_account boolean NOT NULL,
  encrypted_token text,
  refresh_expires_at timestamptz,
  refreshing_at timestamptz,
  PRIMARY KEY(workspace_id,customer_id)
);
CREATE INDEX google_ad_expiry ON google_ad_accounts(refresh_expires_at)
  WHERE encrypted_token IS NOT NULL;
