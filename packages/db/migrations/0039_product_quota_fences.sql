-- deployment-safe-contract: Preserve previous accounting for already deleted media; subsequent deletions release capacity only after object removal is confirmed.
ALTER TABLE media ADD COLUMN storage_charge_released_at timestamptz;
UPDATE media SET storage_charge_released_at = deleted_at WHERE deleted_at IS NOT NULL;
ALTER TABLE automation_dm_dispatches ADD COLUMN request_fingerprint text CHECK (request_fingerprint IS NULL OR request_fingerprint ~ '^[a-f0-9]{64}$');
ALTER TABLE automation_dm_dispatches ADD COLUMN quota_reservation_id text REFERENCES quota_reservations(id) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE media ADD COLUMN upload_bucket_key text,
  ADD COLUMN upload_etag text,
  ADD COLUMN declared_size_bytes bigint CHECK (declared_size_bytes >= 0 AND declared_size_bytes <= 262144000),
  ADD COLUMN upload_size_bytes bigint CHECK (upload_size_bytes >= 0),
  ADD COLUMN upload_size_exact boolean NOT NULL DEFAULT true,
  ADD COLUMN upload_expires_at timestamptz,
  ADD COLUMN storage_reservation_id text REFERENCES quota_reservations(id) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE workspace_file_versions ADD COLUMN upload_bucket_key text,
  ADD COLUMN upload_etag text,
  ADD COLUMN storage_reservation_id text REFERENCES quota_reservations(id) DEFERRABLE INITIALLY DEFERRED;
CREATE FUNCTION fence_upload_selection() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.upload_bucket_key IS NOT NULL AND (NEW.upload_bucket_key IS DISTINCT FROM OLD.upload_bucket_key OR NEW.bucket_key IS DISTINCT FROM OLD.bucket_key) THEN
    RAISE EXCEPTION 'Upload object identities are immutable';
  END IF;
  IF OLD.upload_etag IS NOT NULL AND NEW.upload_etag IS DISTINCT FROM OLD.upload_etag THEN
    RAISE EXCEPTION 'Upload content selection is immutable';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER media_upload_fence BEFORE UPDATE ON media FOR EACH ROW EXECUTE FUNCTION fence_upload_selection();
CREATE TRIGGER workspace_file_versions_upload_fence BEFORE UPDATE ON workspace_file_versions FOR EACH ROW EXECUTE FUNCTION fence_upload_selection();
