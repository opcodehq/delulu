-- Private integration candidate only. Reconcile the two applied migration
-- histories and the original advertising schema before assigning a journal ID.
CREATE TABLE meta_ad_app_revisions (
  id uuid PRIMARY KEY,
  workspace_id text NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  app_id text NOT NULL CHECK (app_id ~ '^[1-9][0-9]{0,24}$'),
  redirect_uri text NOT NULL,
  encrypted_secret text NOT NULL,
  revoked_at timestamptz,
  UNIQUE (workspace_id, id)
);
CREATE UNIQUE INDEX meta_ad_app_active ON meta_ad_app_revisions(workspace_id)
  WHERE revoked_at IS NULL;

CREATE TABLE meta_ad_attempts (
  id uuid PRIMARY KEY,
  workspace_id text NOT NULL,
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  revision_id uuid NOT NULL,
  mode text NOT NULL CHECK (mode IN ('report','manage')),
  state_hash text NOT NULL UNIQUE,
  proof_hash text NOT NULL,
  phase text NOT NULL DEFAULT 'pending',
  expires_at timestamptz NOT NULL DEFAULT clock_timestamp() + interval '10 minutes',
  claimed_at timestamptz,
  encrypted_token text,
  token_deadline timestamptz,
  completion_id uuid,
  receipt jsonb,
  FOREIGN KEY (workspace_id, revision_id) REFERENCES meta_ad_app_revisions(workspace_id,id) ON DELETE CASCADE,
  UNIQUE (workspace_id, completion_id),
  CHECK (phase IN ('pending','issuing','received','selecting','cancelled','completed','expired','uncertain')),
  CHECK ((phase IN ('received','selecting')) = (encrypted_token IS NOT NULL)),
  CHECK ((phase = 'selecting') = (token_deadline IS NOT NULL)),
  CHECK ((phase = 'completed') = (receipt IS NOT NULL)),
  CHECK ((phase = 'completed') = (completion_id IS NOT NULL))
);
CREATE INDEX meta_ad_attempt_expiry ON meta_ad_attempts(expires_at)
  WHERE phase IN ('pending','issuing','received','selecting');

CREATE TABLE meta_ad_grants (
  id uuid PRIMARY KEY,
  workspace_id text NOT NULL,
  revision_id uuid NOT NULL,
  mode text NOT NULL CHECK (mode IN ('report','manage')),
  subject text NOT NULL,
  -- A retired or expired grant retains account identity without a credential.
  encrypted_token text,
  expires_at timestamptz NOT NULL,
  FOREIGN KEY (workspace_id,revision_id) REFERENCES meta_ad_app_revisions(workspace_id,id) ON DELETE CASCADE,
  UNIQUE(workspace_id,id)
);
CREATE INDEX meta_ad_grant_expiry ON meta_ad_grants(expires_at,id) WHERE encrypted_token IS NOT NULL;
CREATE TABLE meta_ad_accounts (
  workspace_id text NOT NULL,
  account_id text NOT NULL CHECK (account_id ~ '^act_[1-9][0-9]{0,24}$'),
  grant_id uuid NOT NULL,
  name text NOT NULL,
  currency text NOT NULL,
  time_zone text NOT NULL,
  account_status integer NOT NULL,
  pixel_id text,
  pixel_revision uuid,
  encrypted_pixel text,
  CHECK ((pixel_id IS NULL)=(pixel_revision IS NULL) AND (pixel_id IS NULL)=(encrypted_pixel IS NULL)),
  PRIMARY KEY(workspace_id,account_id),
  FOREIGN KEY (workspace_id,grant_id) REFERENCES meta_ad_grants(workspace_id,id) ON DELETE CASCADE
);
CREATE INDEX meta_ad_accounts_grant ON meta_ad_accounts(workspace_id,grant_id);

CREATE FUNCTION protect_meta_ad_revision() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL OR
    (NEW.id,NEW.workspace_id,NEW.app_id,NEW.redirect_uri,NEW.encrypted_secret)
      IS DISTINCT FROM (OLD.id,OLD.workspace_id,OLD.app_id,OLD.redirect_uri,OLD.encrypted_secret) THEN
    RAISE EXCEPTION 'Meta advertising revisions can only be retired';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER meta_ad_revision_immutable BEFORE UPDATE ON meta_ad_app_revisions
  FOR EACH ROW EXECUTE FUNCTION protect_meta_ad_revision();

-- Preserve submission evidence after a grant is disconnected or replaced.
CREATE TABLE meta_ad_campaigns (
  workspace_id text NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  revision text NOT NULL CHECK (revision ~ '^[0-9a-f]{64}$'),
  account_id text NOT NULL,
  grant_id uuid NOT NULL,
  draft jsonb NOT NULL,
  previewed_by text NOT NULL,
  validated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  requested_at timestamptz,
  campaign_id text CHECK (campaign_id ~ '^[1-9][0-9]{0,24}$'),
  confirmed_at timestamptz,
  phase text NOT NULL DEFAULT 'previewed' CHECK (phase IN ('previewed','creating','uncertain','paused')),
  PRIMARY KEY (workspace_id,revision),
  UNIQUE (workspace_id,account_id,campaign_id),
  CHECK ((phase='previewed') = (requested_at IS NULL)),
  CHECK ((phase='paused') = (confirmed_at IS NOT NULL)),
  CHECK (phase <> 'paused' OR campaign_id IS NOT NULL),
  CHECK (campaign_id IS NULL OR requested_at IS NOT NULL)
);
CREATE INDEX meta_campaign_history ON meta_ad_campaigns(workspace_id,account_id,grant_id,requested_at DESC,revision DESC)
  WHERE requested_at IS NOT NULL;
CREATE INDEX meta_campaign_expiry ON meta_ad_campaigns(validated_at)
  WHERE phase='previewed';
-- A reconnect must not turn an unresolved submission into a new write.
CREATE UNIQUE INDEX meta_campaign_unresolved ON meta_ad_campaigns(workspace_id,account_id,(draft - 'grantId'))
  WHERE phase IN ('creating','uncertain');

-- Local budget review only. No delivery or activation authority.
CREATE TABLE meta_ad_budget_approvals (
  workspace_id text NOT NULL,
  revision text NOT NULL,
  approval_id uuid NOT NULL,
  sequence_id bigint GENERATED ALWAYS AS IDENTITY,
  account_id text NOT NULL,
  grant_id uuid NOT NULL,
  campaign_id text NOT NULL,
  currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  lifetime_budget_minor bigint NOT NULL CHECK (lifetime_budget_minor > 0),
  approved_by text NOT NULL,
  approved_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  revoked_by text,
  revoked_at timestamptz,
  PRIMARY KEY(workspace_id,approval_id),
  FOREIGN KEY(workspace_id,revision) REFERENCES meta_ad_campaigns(workspace_id,revision) ON DELETE CASCADE,
  CHECK (expires_at = approved_at + interval '15 minutes'),
  CHECK ((revoked_at IS NULL) = (revoked_by IS NULL))
);
CREATE INDEX meta_budget_latest ON meta_ad_budget_approvals(workspace_id,revision,sequence_id DESC);

-- Removing or replacing the selected account clears its pixel. Retirement
-- of an expired grant or app must also erase the independent credential.
CREATE FUNCTION clear_retired_meta_pixels() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE meta_ad_accounts SET pixel_id=NULL,pixel_revision=NULL,encrypted_pixel=NULL
    WHERE workspace_id=NEW.workspace_id AND grant_id=NEW.id AND encrypted_pixel IS NOT NULL;
  RETURN NEW;
END $$;
CREATE TRIGGER meta_pixel_retirement AFTER UPDATE OF encrypted_token ON meta_ad_grants
  FOR EACH ROW WHEN (NEW.encrypted_token IS NULL) EXECUTE FUNCTION clear_retired_meta_pixels();

CREATE TABLE meta_ad_conversions (
  workspace_id text NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  sequence_id bigint GENERATED ALWAYS AS IDENTITY,
  account_id text NOT NULL,
  grant_id uuid NOT NULL,
  pixel_id text NOT NULL,
  pixel_revision uuid NOT NULL,
  event_id uuid NOT NULL,
  event_name text NOT NULL CHECK(event_name IN ('Purchase','Lead')),
  test boolean NOT NULL,
  operator_id text NOT NULL,
  fingerprint text NOT NULL CHECK(fingerprint ~ '^[a-f0-9]{64}$'),
  phase text NOT NULL CHECK(phase IN ('sending','accepted','rejected','uncertain')),
  attempts integer NOT NULL DEFAULT 1 CHECK(attempts>0),
  submitted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(workspace_id,pixel_id,event_id)
);
CREATE INDEX meta_ad_conversion_history ON meta_ad_conversions
  (workspace_id,account_id,grant_id,pixel_revision,sequence_id DESC);
