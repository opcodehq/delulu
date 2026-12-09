-- Authored snapshots are append-only; publication rows keep their original identity.
CREATE TABLE post_revisions (
  id text PRIMARY KEY,
  post_id text NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  revision_number integer NOT NULL CHECK (revision_number > 0),
  schema_version integer NOT NULL DEFAULT 1 CHECK (schema_version = 1),
  content jsonb NOT NULL,
  target_plan jsonb,
  created_by_member_id text NOT NULL REFERENCES workspace_members(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (post_id, revision_number),
  UNIQUE (post_id, id),
  CHECK (target_plan IS NULL OR jsonb_typeof(target_plan) = 'array')
);
ALTER TABLE posts ADD COLUMN draft_revision_id text,
  ADD COLUMN selected_revision_id text,
  ADD COLUMN draft_version integer NOT NULL DEFAULT 0;
ALTER TABLE post_targets ADD COLUMN revision_id text,
  ADD COLUMN superseded_at timestamptz,
  ADD COLUMN retry_safe boolean NOT NULL DEFAULT false;
ALTER TABLE post_reviews ADD COLUMN revision_id text;
INSERT INTO post_revisions (id, post_id, revision_number, content, target_plan, created_by_member_id)
SELECT 'post_revision_' || translate(substr(encode(decode(md5(p.id), 'hex'), 'base64'), 1, 12), '+/', '-_'), p.id, 1, p.content,
  COALESCE((SELECT jsonb_agg(jsonb_build_object(
    'connectionId', t.connection_id, 'groupId', t.group_id, 'settings', t.settings,
    'scheduledAt', t.scheduled_at) ORDER BY t.created_at, t.id)
    FROM post_targets t WHERE t.post_id = p.id), '[]'::jsonb), p.created_by_member_id
FROM posts p;
UPDATE posts SET draft_revision_id = 'post_revision_' || translate(substr(encode(decode(md5(id), 'hex'), 'base64'), 1, 12), '+/', '-_'),
  selected_revision_id = 'post_revision_' || translate(substr(encode(decode(md5(id), 'hex'), 'base64'), 1, 12), '+/', '-_'), draft_version = 1;
UPDATE post_targets t SET revision_id = p.selected_revision_id FROM posts p WHERE t.post_id = p.id;
UPDATE post_reviews r SET revision_id = p.selected_revision_id FROM posts p WHERE r.post_id = p.id;
ALTER TABLE posts ADD FOREIGN KEY (id, draft_revision_id) REFERENCES post_revisions(post_id, id) DEFERRABLE INITIALLY DEFERRED,
  ADD FOREIGN KEY (id, selected_revision_id) REFERENCES post_revisions(post_id, id) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE post_targets ADD FOREIGN KEY (post_id, revision_id) REFERENCES post_revisions(post_id, id);
ALTER TABLE post_reviews ADD FOREIGN KEY (post_id, revision_id) REFERENCES post_revisions(post_id, id);
CREATE INDEX post_revisions_post_idx ON post_revisions(post_id, revision_number DESC);
CREATE FUNCTION reject_post_revision_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Post revisions are immutable';
END $$;
CREATE TRIGGER post_revisions_immutable BEFORE UPDATE ON post_revisions
  FOR EACH ROW EXECUTE FUNCTION reject_post_revision_update();
-- Older producers can still insert posts and targets. Bind their initial snapshot
-- immediately so new workers never read a later mutable draft by accident.
CREATE FUNCTION initialize_post_revision() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE snapshot_id text;
BEGIN
  snapshot_id := 'post_revision_' || translate(substr(encode(decode(md5(NEW.id), 'hex'), 'base64'), 1, 12), '+/', '-_');
  INSERT INTO post_revisions(id, post_id, revision_number, content, created_by_member_id)
    VALUES(snapshot_id, NEW.id, 1, NEW.content, NEW.created_by_member_id);
  UPDATE posts SET draft_revision_id = snapshot_id, selected_revision_id = snapshot_id,
    draft_version = 1 WHERE id = NEW.id;
  RETURN NEW;
END $$;
CREATE TRIGGER posts_initialize_revision AFTER INSERT ON posts
  FOR EACH ROW EXECUTE FUNCTION initialize_post_revision();
CREATE FUNCTION bind_post_target_revision() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.revision_id IS NULL THEN
    SELECT selected_revision_id INTO NEW.revision_id FROM posts WHERE id = NEW.post_id;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER post_targets_bind_revision BEFORE INSERT ON post_targets
  FOR EACH ROW EXECUTE FUNCTION bind_post_target_revision();
-- Fence destructive writes by older application versions once external work has
-- begun. Legacy inserts remain supported; authorship updates use revisions.
CREATE FUNCTION protect_started_post_target() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (OLD.attempts > 0 OR OLD.status IN ('publishing', 'published') OR OLD.provider_state <> '{}'::jsonb
      OR OLD.platform_post_id IS NOT NULL OR OLD.platform_post_url IS NOT NULL OR OLD.posted_at IS NOT NULL)
      AND EXISTS (SELECT 1 FROM posts WHERE id = OLD.post_id) THEN
    IF TG_OP = 'DELETE' THEN
      RAISE EXCEPTION 'Started publication targets cannot be deleted';
    END IF;
    IF NEW.revision_id IS DISTINCT FROM OLD.revision_id
      OR NEW.group_id IS DISTINCT FROM OLD.group_id
      OR NEW.settings IS DISTINCT FROM OLD.settings
      OR NEW.connection_id IS DISTINCT FROM OLD.connection_id
      OR NEW.superseded_at IS DISTINCT FROM OLD.superseded_at THEN
      RAISE EXCEPTION 'Started publication targets cannot be replaced';
    END IF;
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER post_targets_protect_execution BEFORE UPDATE OR DELETE ON post_targets
  FOR EACH ROW EXECUTE FUNCTION protect_started_post_target();
