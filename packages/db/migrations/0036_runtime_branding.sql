-- deployment-safe-contract: public_slug is deterministically backfilled in this transaction before requiring the new field; existing writers receive it from the insert trigger.
ALTER TABLE brands ADD COLUMN public_slug text;
UPDATE brands SET public_slug = 'brand-' || substr(md5(id), 1, 24);
ALTER TABLE brands ALTER COLUMN public_slug SET NOT NULL;
ALTER TABLE brands ADD CONSTRAINT brands_public_slug_unique UNIQUE (public_slug);
ALTER TABLE brands ADD CONSTRAINT brands_public_slug_format CHECK (public_slug ~ '^brand-[a-f0-9]{24}$');
ALTER TABLE brands ADD COLUMN published boolean NOT NULL DEFAULT false;
ALTER TABLE brands ADD COLUMN logo_url text;
ALTER TABLE brands ADD COLUMN dark_logo_url text;
ALTER TABLE brands ADD COLUMN support_url text;
ALTER TABLE brands ADD COLUMN privacy_url text;
ALTER TABLE brands ADD COLUMN terms_url text;

CREATE FUNCTION initialize_brand_slug() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.public_slug := 'brand-' || substr(md5(NEW.id), 1, 24);
  RETURN NEW;
END;
$$;
CREATE TRIGGER brands_initialize_slug BEFORE INSERT ON brands
FOR EACH ROW EXECUTE FUNCTION initialize_brand_slug();
