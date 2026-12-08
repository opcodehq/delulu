ALTER TABLE workspaces ALTER COLUMN billing_owner_user_id DROP NOT NULL;
ALTER TABLE workspaces ADD COLUMN agency_id text REFERENCES agencies(id) ON DELETE RESTRICT;
ALTER TABLE workspaces ADD COLUMN agency_creation_key text;
ALTER TABLE workspaces ADD COLUMN agency_creator_access_requested boolean NOT NULL DEFAULT false;
ALTER TABLE workspaces ALTER COLUMN billing_account_id SET NOT NULL;
ALTER TABLE workspaces ADD CONSTRAINT workspaces_id_agency_key UNIQUE (id, agency_id);
CREATE UNIQUE INDEX workspaces_agency_creation_key ON workspaces(agency_id, agency_creation_key);
CREATE INDEX workspaces_agency_id_idx ON workspaces(agency_id) WHERE agency_id IS NOT NULL;

CREATE OR REPLACE FUNCTION bind_legacy_workspace_billing_account() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE account_kind text; account_owner text; account_agency text;
BEGIN
  IF NEW.agency_id IS NULL THEN
    IF NEW.billing_owner_user_id IS NULL THEN
      RAISE EXCEPTION 'An individual workspace requires a personal payer' USING ERRCODE = '23514';
    END IF;
    IF NEW.billing_account_id IS NULL THEN
      NEW.billing_account_id = ensure_personal_billing_account(NEW.billing_owner_user_id);
    ELSIF TG_OP = 'UPDATE' AND NEW.billing_owner_user_id IS DISTINCT FROM OLD.billing_owner_user_id
      AND NEW.billing_account_id IS NOT DISTINCT FROM OLD.billing_account_id THEN
      NEW.billing_account_id = ensure_personal_billing_account(NEW.billing_owner_user_id);
    END IF;
  ELSIF NEW.billing_owner_user_id IS NOT NULL OR NEW.is_personal OR NEW.clerk_org_id IS NOT NULL THEN
    RAISE EXCEPTION 'Agency customers require an agency account without a personal payer or organization mirror' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.agency_id IS DISTINCT FROM OLD.agency_id THEN
    RAISE EXCEPTION 'Customer ownership requires a dedicated transfer operation' USING ERRCODE = '23514';
  END IF;
  SELECT kind, owner_user_id, agency_id INTO account_kind, account_owner, account_agency
    FROM billing_accounts WHERE id = NEW.billing_account_id;
  IF (NEW.agency_id IS NULL AND (account_kind IS DISTINCT FROM 'personal' OR account_owner IS DISTINCT FROM NEW.billing_owner_user_id))
    OR (NEW.agency_id IS NOT NULL AND (account_kind IS DISTINCT FROM 'agency' OR account_agency IS DISTINCT FROM NEW.agency_id)) THEN
    RAISE EXCEPTION 'Workspace billing account must match its ownership' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
DROP TRIGGER workspaces_bind_billing_account ON workspaces;
CREATE TRIGGER workspaces_bind_billing_account BEFORE INSERT OR UPDATE OF billing_owner_user_id, billing_account_id, agency_id, is_personal, clerk_org_id ON workspaces
FOR EACH ROW EXECUTE FUNCTION bind_legacy_workspace_billing_account();

CREATE TABLE agency_customer_access (
  id text PRIMARY KEY,
  agency_id text NOT NULL REFERENCES agencies(id) ON DELETE CASCADE,
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role workspace_role NOT NULL CHECK (role IN ('admin', 'editor', 'viewer', 'approver')),
  scope text NOT NULL CHECK (scope IN ('all', 'selected')),
  created_by_user_id text NOT NULL REFERENCES users(id),
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(id, agency_id)
);
CREATE INDEX agency_customer_access_user_idx ON agency_customer_access(user_id, agency_id) WHERE revoked_at IS NULL;
CREATE TABLE agency_customer_access_workspaces (
  access_id text NOT NULL,
  agency_id text NOT NULL,
  workspace_id text NOT NULL,
  PRIMARY KEY(access_id, workspace_id),
  FOREIGN KEY(access_id, agency_id) REFERENCES agency_customer_access(id, agency_id) ON DELETE CASCADE,
  FOREIGN KEY(workspace_id, agency_id) REFERENCES workspaces(id, agency_id) ON DELETE CASCADE
);
ALTER TABLE workspace_members ADD COLUMN agency_managed boolean NOT NULL DEFAULT false;

-- Membership rows are retained after revocation because authored content refers
-- to their stable IDs. Only this live view supplies agency-derived authority.
CREATE VIEW live_workspace_members AS
SELECT m.id, m.workspace_id, m.user_id,
  CASE WHEN m.agency_managed THEN granted.role ELSE m.role END AS role,
  m.created_at, m.updated_at, m.agency_managed
FROM workspace_members m
JOIN workspaces w ON w.id = m.workspace_id AND w.deleted_at IS NULL
LEFT JOIN LATERAL (
  SELECT a.role FROM agency_customer_access a
  WHERE a.agency_id = w.agency_id AND a.user_id = m.user_id AND a.revoked_at IS NULL
    AND (a.scope = 'all' OR EXISTS (SELECT 1 FROM agency_customer_access_workspaces s WHERE s.access_id = a.id AND s.workspace_id = w.id))
  ORDER BY CASE a.role WHEN 'admin' THEN 4 WHEN 'editor' THEN 3 WHEN 'approver' THEN 2 ELSE 1 END DESC, a.created_at, a.id
  LIMIT 1
) granted ON m.agency_managed
WHERE NOT m.agency_managed OR granted.role IS NOT NULL;

CREATE TABLE agency_customer_invitations (
  id text PRIMARY KEY,
  agency_id text NOT NULL REFERENCES agencies(id) ON DELETE CASCADE,
  email text NOT NULL,
  role workspace_role NOT NULL CHECK (role IN ('admin', 'editor', 'viewer', 'approver')),
  scope text NOT NULL CHECK (scope IN ('all', 'selected')),
  token_hash text NOT NULL UNIQUE,
  created_by_user_id text NOT NULL REFERENCES users(id),
  expires_at timestamptz NOT NULL DEFAULT (now() + interval '7 days'),
  revoked_at timestamptz,
  accepted_at timestamptz,
  accepted_by_user_id text REFERENCES users(id),
  access_id text REFERENCES agency_customer_access(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(id, agency_id),
  CHECK ((accepted_at IS NULL AND accepted_by_user_id IS NULL AND access_id IS NULL)
    OR (accepted_at IS NOT NULL AND accepted_by_user_id IS NOT NULL AND access_id IS NOT NULL))
);
CREATE INDEX agency_customer_invitations_agency_idx ON agency_customer_invitations(agency_id, created_at);
CREATE TABLE agency_customer_invitation_workspaces (
  invitation_id text NOT NULL,
  agency_id text NOT NULL,
  workspace_id text NOT NULL,
  PRIMARY KEY(invitation_id, workspace_id),
  FOREIGN KEY(invitation_id, agency_id) REFERENCES agency_customer_invitations(id, agency_id) ON DELETE CASCADE,
  FOREIGN KEY(workspace_id, agency_id) REFERENCES workspaces(id, agency_id) ON DELETE CASCADE
);
