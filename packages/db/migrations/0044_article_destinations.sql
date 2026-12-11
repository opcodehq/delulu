-- deployment-safe-contract: The replacement provider check accepts every value the dropped check accepted, so running writers keep working; new columns are nullable or defaulted.
ALTER TABLE cms_connections ADD CONSTRAINT cms_connections_provider_v2_check CHECK (provider IN ('wordpress_self_hosted','wordpress_com','shopify','wix','webflow')) NOT VALID;
ALTER TABLE cms_connections VALIDATE CONSTRAINT cms_connections_provider_v2_check;
ALTER TABLE cms_connections DROP CONSTRAINT cms_connections_provider_check;
-- Provider-specific destination selection (blog, author, collection and field mapping). Never holds credentials.
ALTER TABLE cms_connections ADD COLUMN settings jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(settings) = 'object');
-- Authorization requests are bound to the provider that issued them. Existing rows were WordPress.com requests.
ALTER TABLE cms_oauth_states ADD COLUMN provider text NOT NULL DEFAULT 'wordpress_com' CHECK (provider IN ('wordpress_com','shopify','wix','webflow'));
ALTER TABLE cms_oauth_states ADD COLUMN shop_domain text;
-- A Webflow grant covering several sites waits here, encrypted and bound to the expiring state, until one site is chosen.
ALTER TABLE cms_oauth_states ADD COLUMN encrypted_grant text;
-- Providers with separate draft and live identities (Wix) record the live identity next to the editable one.
ALTER TABLE article_publications ADD COLUMN remote_live_id text;
CREATE OR REPLACE FUNCTION fence_article_publication() RETURNS trigger LANGUAGE plpgsql AS $$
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
  IF OLD.remote_live_id IS NOT NULL AND NEW.remote_live_id IS DISTINCT FROM OLD.remote_live_id THEN
    RAISE EXCEPTION 'Article publication receipt is immutable';
  END IF;
  RETURN NEW;
END $$;
