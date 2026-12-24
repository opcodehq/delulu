-- Timestamps are Unix milliseconds. JSON columns hold arrays.
CREATE TABLE content (
  id TEXT PRIMARY KEY,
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
  external_key TEXT UNIQUE,
  created_by TEXT NOT NULL,
  -- Counts writing changes only. Moving a card never conflicts with an edit.
  version INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  stage_changed_at INTEGER NOT NULL,
  archived_at INTEGER
);
CREATE INDEX content_board ON content (stage, stage_changed_at DESC, id) WHERE archived_at IS NULL;
CREATE INDEX content_recent ON content (created_at DESC, id);

CREATE TABLE docs (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  archived_at INTEGER
);

CREATE TABLE activity (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at INTEGER NOT NULL,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  subject_type TEXT NOT NULL,
  subject_id TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT ''
);
CREATE INDEX activity_subject ON activity (subject_id, id DESC);
CREATE INDEX activity_recent ON activity (at DESC, id DESC);

CREATE TABLE agent_tokens (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  last_used_at INTEGER
);

CREATE TABLE login_failures (
  address TEXT PRIMARY KEY,
  failures INTEGER NOT NULL,
  window_started_at INTEGER NOT NULL
);

-- One Delulu workspace per installation.
CREATE TABLE delulu_connection (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  encrypted_key TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  workspace_name TEXT NOT NULL,
  connected_at INTEGER NOT NULL
);

-- The exact request is saved before it is sent. An unconfirmed send can then
-- be repeated byte for byte, and Delulu returns the original post.
CREATE TABLE deliveries (
  id TEXT PRIMARY KEY,
  content_id TEXT NOT NULL REFERENCES content (id),
  workspace_id TEXT NOT NULL,
  request TEXT NOT NULL,
  accounts TEXT NOT NULL,
  state TEXT NOT NULL,
  post_id TEXT,
  post_status TEXT,
  targets TEXT NOT NULL DEFAULT '[]',
  scheduled_at INTEGER,
  error TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  checked_at INTEGER NOT NULL
);
CREATE INDEX deliveries_content ON deliveries (content_id, created_at DESC);
-- Only one unconfirmed send per piece of content, enforced across tabs.
CREATE UNIQUE INDEX deliveries_unconfirmed ON deliveries (content_id) WHERE state = 'unconfirmed';
