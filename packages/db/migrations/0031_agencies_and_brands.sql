CREATE TABLE agencies (
  id text PRIMARY KEY,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 100 AND name ~ '[^[:space:]]'),
  created_by_user_id text REFERENCES users(id) ON DELETE SET NULL,
  creation_key text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (created_by_user_id, creation_key)
);
CREATE TABLE agency_members (
  id text PRIMARY KEY,
  agency_id text NOT NULL REFERENCES agencies(id) ON DELETE CASCADE,
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('owner', 'admin', 'member')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (agency_id, user_id)
);
CREATE INDEX agency_members_user_id_idx ON agency_members(user_id);
CREATE TABLE brands (
  id text PRIMARY KEY,
  agency_id text NOT NULL UNIQUE REFERENCES agencies(id) ON DELETE CASCADE,
  display_name text NOT NULL CHECK (char_length(display_name) BETWEEN 1 AND 100 AND display_name ~ '[^[:space:]]'),
  accent_color text NOT NULL DEFAULT '#4f46e5' CHECK (accent_color ~ '^#[0-9a-fA-F]{6}$'),
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
