-- A target whose attempts all ended in a definite failure (retry_safe) created
-- nothing remotely and kept no checkpoint, so its plan may be replaced like an
-- untouched target. Every other started target stays fenced.
CREATE OR REPLACE FUNCTION protect_started_post_target() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (OLD.attempts > 0 OR OLD.status IN ('publishing', 'published') OR OLD.provider_state <> '{}'::jsonb
      OR OLD.platform_post_id IS NOT NULL OR OLD.platform_post_url IS NOT NULL OR OLD.posted_at IS NOT NULL)
      AND NOT (OLD.retry_safe AND OLD.status IN ('pending', 'failed') AND OLD.provider_state = '{}'::jsonb
        AND OLD.platform_post_id IS NULL AND OLD.platform_post_url IS NULL AND OLD.posted_at IS NULL)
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
