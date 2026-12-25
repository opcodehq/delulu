-- Everything belongs to a Delulu workspace, and people sign in with Delulu.
-- Rows from before this have no workspace, so nobody can see them until one is set.
PRAGMA defer_foreign_keys = on;

CREATE TABLE content_new (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  title TEXT NOT NULL,
  stage TEXT NOT NULL,
  format TEXT NOT NULL,
  platforms TEXT NOT NULL DEFAULT '[]',
  tags TEXT NOT NULL DEFAULT '[]',
  links TEXT NOT NULL DEFAULT '[]',
  positioning TEXT NOT NULL DEFAULT '',
  script TEXT NOT NULL DEFAULT '',
  caption TEXT NOT NULL DEFAULT '',
  -- Lets an agent repeat a create safely after a lost response.
  external_key TEXT,
  -- A person has a user ID. An agent or Delulu itself has only a name.
  created_by TEXT NOT NULL,
  created_by_user_id TEXT,
  -- Counts writing changes only. Moving a card never conflicts with an edit.
  version INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  stage_changed_at INTEGER NOT NULL,
  archived_at INTEGER,
  UNIQUE (workspace_id, external_key)
);
INSERT INTO content_new (id, workspace_id, title, stage, format, platforms, tags, links,
  positioning, script, caption, external_key, created_by, version, created_at, updated_at,
  stage_changed_at, archived_at)
SELECT id, '', title, stage, format, platforms, tags, links, positioning, script, caption,
  external_key, created_by, version, created_at, updated_at, stage_changed_at, archived_at
FROM content;
DROP TABLE content;
ALTER TABLE content_new RENAME TO content;
CREATE INDEX content_board ON content (workspace_id, stage, stage_changed_at DESC, id) WHERE archived_at IS NULL;
CREATE INDEX content_recent ON content (workspace_id, created_at DESC, id);

ALTER TABLE docs ADD COLUMN workspace_id TEXT NOT NULL DEFAULT '';
ALTER TABLE docs ADD COLUMN created_by_user_id TEXT;
CREATE INDEX docs_workspace ON docs (workspace_id, created_at, id);

ALTER TABLE activity ADD COLUMN workspace_id TEXT NOT NULL DEFAULT '';
ALTER TABLE activity ADD COLUMN actor_user_id TEXT;
DROP INDEX activity_recent;
CREATE INDEX activity_recent ON activity (workspace_id, id DESC);

ALTER TABLE agent_tokens ADD COLUMN workspace_id TEXT NOT NULL DEFAULT '';
CREATE INDEX agent_tokens_workspace ON agent_tokens (workspace_id, created_at DESC);

CREATE INDEX deliveries_open ON deliveries (workspace_id, checked_at) WHERE state = 'accepted';

-- Replaced by signing in with Delulu.
DROP TABLE login_failures;
DROP TABLE delulu_connection;
