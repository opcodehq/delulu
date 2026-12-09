CREATE TABLE cms_connections (
  id text PRIMARY KEY,
  workspace_id text NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  provider text NOT NULL CHECK (provider IN ('wordpress_self_hosted','wordpress_com')),
  name text NOT NULL,
  site_url text NOT NULL,
  site_id text,
  encrypted_credentials text NOT NULL,
  cipher_version text NOT NULL DEFAULT 'v1' CHECK (cipher_version = 'v1'),
  can_publish boolean NOT NULL,
  connected_at timestamptz NOT NULL DEFAULT now(),
  disconnected_at timestamptz,
  UNIQUE (workspace_id, id)
);
CREATE UNIQUE INDEX cms_connections_site_idx ON cms_connections(workspace_id, provider, COALESCE(site_id, site_url));
CREATE TABLE articles (
  id text PRIMARY KEY,
  workspace_id text NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  draft_revision_id text NOT NULL,
  draft_version integer NOT NULL CHECK (draft_version > 0),
  creation_key text NOT NULL,
  created_by_user_id text NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, creation_key),
  UNIQUE (workspace_id, id)
);
CREATE TABLE article_revisions (
  id text PRIMARY KEY,
  article_id text NOT NULL REFERENCES articles(id) ON DELETE CASCADE,
  revision_number integer NOT NULL CHECK (revision_number > 0),
  schema_version integer NOT NULL DEFAULT 1 CHECK (schema_version = 1),
  content jsonb NOT NULL CHECK (jsonb_typeof(content) = 'object'),
  created_by_user_id text NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (article_id, id),
  UNIQUE (article_id, revision_number)
);
ALTER TABLE articles ADD FOREIGN KEY (id, draft_revision_id) REFERENCES article_revisions(article_id, id) DEFERRABLE INITIALLY DEFERRED;
CREATE FUNCTION reject_article_revision_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Article revisions are immutable';
END $$;
CREATE TRIGGER article_revisions_immutable BEFORE UPDATE ON article_revisions FOR EACH ROW EXECUTE FUNCTION reject_article_revision_update();
CREATE TABLE article_publications (
  id text PRIMARY KEY,
  workspace_id text NOT NULL,
  article_id text NOT NULL,
  connection_id text NOT NULL,
  revision_id text NOT NULL,
  operation text NOT NULL CHECK (operation IN ('create','update')),
  options jsonb NOT NULL CHECK (jsonb_typeof(options) = 'object'),
  idempotency_key text NOT NULL,
  request_fingerprint text NOT NULL,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','running','succeeded','failed','unknown','cancelled')),
  scheduled_at timestamptz NOT NULL,
  remote_id text,
  remote_url text,
  error text,
  created_by_user_id text NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (workspace_id, article_id) REFERENCES articles(workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, connection_id) REFERENCES cms_connections(workspace_id, id),
  FOREIGN KEY (article_id, revision_id) REFERENCES article_revisions(article_id, id),
  UNIQUE (workspace_id, idempotency_key),
  CHECK (operation <> 'update' OR remote_id IS NOT NULL),
  CHECK (status <> 'succeeded' OR remote_id IS NOT NULL)
);
CREATE UNIQUE INDEX article_publications_create_idx ON article_publications(article_id, connection_id) WHERE operation = 'create' AND status NOT IN ('failed','cancelled');
CREATE UNIQUE INDEX article_publications_active_idx ON article_publications(article_id, connection_id) WHERE status IN ('queued','running','unknown');
CREATE INDEX articles_workspace_idx ON articles(workspace_id, updated_at DESC, id);
CREATE INDEX article_publications_article_idx ON article_publications(article_id, created_at DESC, id);
CREATE FUNCTION fence_article_publication() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.workspace_id <> OLD.workspace_id OR NEW.article_id <> OLD.article_id OR NEW.connection_id <> OLD.connection_id
    OR NEW.revision_id <> OLD.revision_id OR NEW.operation <> OLD.operation OR NEW.options <> OLD.options
    OR NEW.idempotency_key <> OLD.idempotency_key OR NEW.request_fingerprint <> OLD.request_fingerprint
    OR NEW.scheduled_at <> OLD.scheduled_at OR NEW.created_by_user_id <> OLD.created_by_user_id THEN
    RAISE EXCEPTION 'Article publication selection is immutable';
  END IF;
  IF OLD.remote_id IS NOT NULL AND NEW.remote_id IS DISTINCT FROM OLD.remote_id THEN
    RAISE EXCEPTION 'Article publication receipt is immutable';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER article_publications_fence BEFORE UPDATE ON article_publications FOR EACH ROW EXECUTE FUNCTION fence_article_publication();
CREATE TABLE cms_oauth_states (
  state_hash text PRIMARY KEY,
  workspace_id text NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id text NOT NULL REFERENCES users(id),
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz
);
