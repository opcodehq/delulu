CREATE TABLE billing_accounts (
  id text PRIMARY KEY,
  kind text NOT NULL CHECK (kind IN ('personal', 'agency')),
  owner_user_id text UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  agency_id text UNIQUE REFERENCES agencies(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (
    (kind = 'personal' AND owner_user_id IS NOT NULL AND agency_id IS NULL)
    OR (kind = 'agency' AND owner_user_id IS NULL AND agency_id IS NOT NULL)
  )
);
CREATE TABLE billing_account_members (
  billing_account_id text NOT NULL REFERENCES billing_accounts(id) ON DELETE CASCADE,
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('owner', 'admin')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (billing_account_id, user_id)
);
CREATE INDEX billing_account_members_user_id_idx ON billing_account_members(user_id);
ALTER TABLE workspaces ADD COLUMN billing_account_id text REFERENCES billing_accounts(id) ON DELETE SET NULL;
CREATE INDEX workspaces_billing_account_id_idx ON workspaces(billing_account_id);

CREATE FUNCTION ensure_personal_billing_account(p_user_id text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE account_id text;
BEGIN
  INSERT INTO billing_accounts (id, kind, owner_user_id)
  VALUES ('billing_account_' || substr(translate(encode(decode(md5(p_user_id), 'hex'), 'base64'), '+/', '-_'), 1, 12), 'personal', p_user_id)
  ON CONFLICT (owner_user_id) DO UPDATE SET owner_user_id = EXCLUDED.owner_user_id
  RETURNING id INTO account_id;
  RETURN account_id;
END
$$;

INSERT INTO billing_accounts (id, kind, owner_user_id)
SELECT 'billing_account_' || substr(translate(encode(decode(md5(id), 'hex'), 'base64'), '+/', '-_'), 1, 12), 'personal', id FROM users;
INSERT INTO billing_accounts (id, kind, agency_id)
SELECT 'billing_account_' || substr(translate(encode(decode(md5(id), 'hex'), 'base64'), '+/', '-_'), 1, 12), 'agency', id FROM agencies;
INSERT INTO billing_account_members (billing_account_id, user_id, role)
SELECT b.id, m.user_id, 'owner' FROM billing_accounts b
JOIN agency_members m ON m.agency_id = b.agency_id WHERE m.role = 'owner';
UPDATE workspaces w SET billing_account_id = b.id
FROM billing_accounts b WHERE b.owner_user_id = w.billing_owner_user_id;

-- Legacy writers retain their personal payer. Agency assignment waits for the
-- complete account-based entitlement and usage resolver.
CREATE FUNCTION bind_legacy_workspace_billing_account() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE account_kind text; account_owner text;
BEGIN
  IF NEW.billing_account_id IS NULL THEN
    NEW.billing_account_id = ensure_personal_billing_account(NEW.billing_owner_user_id);
  ELSIF TG_OP = 'UPDATE' AND NEW.billing_owner_user_id IS DISTINCT FROM OLD.billing_owner_user_id
    AND NEW.billing_account_id IS NOT DISTINCT FROM OLD.billing_account_id THEN
    NEW.billing_account_id = ensure_personal_billing_account(NEW.billing_owner_user_id);
  END IF;
  SELECT kind, owner_user_id INTO account_kind, account_owner FROM billing_accounts WHERE id = NEW.billing_account_id;
  IF account_kind IS DISTINCT FROM 'personal' OR account_owner IS DISTINCT FROM NEW.billing_owner_user_id THEN
    RAISE EXCEPTION 'Workspace account must match its existing personal payer' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER workspaces_bind_billing_account BEFORE INSERT OR UPDATE OF billing_owner_user_id, billing_account_id ON workspaces
FOR EACH ROW EXECUTE FUNCTION bind_legacy_workspace_billing_account();
