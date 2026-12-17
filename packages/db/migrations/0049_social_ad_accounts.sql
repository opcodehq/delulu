-- deployment-safe-expand: Additive table for read-first social advertising account grants across TikTok, LinkedIn, Pinterest, X, and Snapchat Ads.
CREATE TABLE social_ad_accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id text NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  provider text NOT NULL CHECK (
    provider IN (
      'tiktok_ads',
      'linkedin_ads',
      'pinterest_ads',
      'x_ads',
      'snapchat_ads'
    )
  ),
  external_account_id text NOT NULL,
  account_name text NOT NULL,
  currency text NOT NULL,
  time_zone text NOT NULL DEFAULT 'UTC',
  encrypted_access_token text NOT NULL,
  token_cipher_version text NOT NULL DEFAULT 'aes-256-gcm-v1',
  token_expires_at timestamptz,
  connected_by_user_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz,
  UNIQUE (workspace_id, provider, external_account_id)
);

CREATE INDEX social_ad_accounts_workspace_active_idx
  ON social_ad_accounts (workspace_id, provider)
  WHERE revoked_at IS NULL;
