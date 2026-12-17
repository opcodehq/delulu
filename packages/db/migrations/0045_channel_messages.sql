-- Authored channel messages and their per-destination sends/edits. This is a
-- separate content kind from social posts, articles and customer inbox
-- conversations. The durable job runtime remains the only scheduler.

-- A provider grant (Telegram: one customer-owned bot). One grant can reach
-- several destinations; credentials are encrypted with the token cipher.
CREATE TABLE channel_connections (
  id text PRIMARY KEY,
  workspace_id text NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  provider text NOT NULL CHECK (provider IN ('telegram')),
  account_id text NOT NULL,
  name text NOT NULL,
  encrypted_credentials text NOT NULL,
  cipher_version text NOT NULL DEFAULT 'v1' CHECK (cipher_version = 'v1'),
  created_by_user_id text NOT NULL REFERENCES users(id),
  connected_at timestamptz NOT NULL DEFAULT now(),
  disconnected_at timestamptz,
  UNIQUE (workspace_id, provider, account_id),
  UNIQUE (workspace_id, id)
);

-- A verified place the grant can post to: channel, group or forum topic.
CREATE TABLE channel_destinations (
  id text PRIMARY KEY,
  workspace_id text NOT NULL,
  connection_id text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('channel', 'group', 'topic')),
  remote_chat_id text NOT NULL,
  remote_thread_id text,
  title text NOT NULL,
  can_edit boolean NOT NULL,
  verified_at timestamptz NOT NULL DEFAULT now(),
  disconnected_at timestamptz,
  FOREIGN KEY (workspace_id, connection_id) REFERENCES channel_connections(workspace_id, id) ON DELETE CASCADE,
  UNIQUE (workspace_id, id),
  CHECK ((kind = 'topic') = (remote_thread_id IS NOT NULL))
);
CREATE UNIQUE INDEX channel_destinations_remote_idx ON channel_destinations(connection_id, remote_chat_id, COALESCE(remote_thread_id, ''));

CREATE TABLE channel_messages (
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
CREATE INDEX channel_messages_workspace_idx ON channel_messages(workspace_id, updated_at DESC, id);

CREATE TABLE channel_message_revisions (
  id text PRIMARY KEY,
  message_id text NOT NULL REFERENCES channel_messages(id) ON DELETE CASCADE,
  revision_number integer NOT NULL CHECK (revision_number > 0),
  schema_version integer NOT NULL DEFAULT 1 CHECK (schema_version = 1),
  content jsonb NOT NULL CHECK (jsonb_typeof(content) = 'object'),
  created_by_user_id text NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (message_id, id),
  UNIQUE (message_id, revision_number)
);
ALTER TABLE channel_messages ADD FOREIGN KEY (id, draft_revision_id) REFERENCES channel_message_revisions(message_id, id) DEFERRABLE INITIALLY DEFERRED;
CREATE FUNCTION reject_channel_message_revision_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Channel message revisions are immutable';
END $$;
CREATE TRIGGER channel_message_revisions_immutable BEFORE UPDATE ON channel_message_revisions FOR EACH ROW EXECUTE FUNCTION reject_channel_message_revision_update();

-- One row per destination per operation. `running` is written and committed
-- before the provider call; a row found `running` again becomes `unknown` and
-- is never repeated automatically. `failed` means definitely not applied.
CREATE TABLE channel_message_deliveries (
  id text PRIMARY KEY,
  workspace_id text NOT NULL,
  message_id text NOT NULL,
  destination_id text NOT NULL,
  revision_id text NOT NULL,
  operation text NOT NULL CHECK (operation IN ('send', 'edit')),
  send_delivery_id text REFERENCES channel_message_deliveries(id),
  options jsonb NOT NULL CHECK (jsonb_typeof(options) = 'object'),
  idempotency_key text NOT NULL,
  request_fingerprint text NOT NULL,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'succeeded', 'failed', 'unknown', 'cancelled')),
  scheduled_at timestamptz NOT NULL,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  remote_message_ids text[] NOT NULL DEFAULT '{}',
  remote_url text,
  error text,
  created_by_user_id text NOT NULL REFERENCES users(id),
  resolved_by_user_id text REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (workspace_id, message_id) REFERENCES channel_messages(workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, destination_id) REFERENCES channel_destinations(workspace_id, id),
  FOREIGN KEY (message_id, revision_id) REFERENCES channel_message_revisions(message_id, id),
  UNIQUE (workspace_id, idempotency_key, destination_id),
  CHECK ((operation = 'edit') = (send_delivery_id IS NOT NULL)),
  CHECK (operation <> 'edit' OR cardinality(remote_message_ids) > 0),
  CHECK (status <> 'succeeded' OR cardinality(remote_message_ids) > 0)
);
-- A message reaches a destination at most once; later changes are edits.
CREATE UNIQUE INDEX channel_message_deliveries_send_idx ON channel_message_deliveries(message_id, destination_id) WHERE operation = 'send' AND status NOT IN ('failed', 'cancelled');
CREATE UNIQUE INDEX channel_message_deliveries_edit_idx ON channel_message_deliveries(send_delivery_id) WHERE operation = 'edit' AND status IN ('queued', 'running');
CREATE INDEX channel_message_deliveries_message_idx ON channel_message_deliveries(message_id, created_at DESC, id);
CREATE INDEX channel_message_deliveries_active_idx ON channel_message_deliveries(workspace_id, status) WHERE status IN ('queued', 'running');
CREATE FUNCTION fence_channel_message_delivery() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.workspace_id <> OLD.workspace_id OR NEW.message_id <> OLD.message_id OR NEW.destination_id <> OLD.destination_id
    OR NEW.revision_id <> OLD.revision_id OR NEW.operation <> OLD.operation
    OR NEW.send_delivery_id IS DISTINCT FROM OLD.send_delivery_id OR NEW.options <> OLD.options
    OR NEW.idempotency_key <> OLD.idempotency_key OR NEW.request_fingerprint <> OLD.request_fingerprint
    OR NEW.scheduled_at <> OLD.scheduled_at OR NEW.created_by_user_id <> OLD.created_by_user_id THEN
    RAISE EXCEPTION 'Channel message delivery selection is immutable';
  END IF;
  IF cardinality(OLD.remote_message_ids) > 0 AND NEW.remote_message_ids <> OLD.remote_message_ids THEN
    RAISE EXCEPTION 'Channel message delivery receipt is immutable';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER channel_message_deliveries_fence BEFORE UPDATE ON channel_message_deliveries FOR EACH ROW EXECUTE FUNCTION fence_channel_message_delivery();
-- Usable destinations: what quota counts as connected channel accounts.
CREATE VIEW active_channel_destinations AS
  SELECT d.* FROM channel_destinations d JOIN channel_connections c ON c.id = d.connection_id
  WHERE d.disconnected_at IS NULL AND c.disconnected_at IS NULL;
