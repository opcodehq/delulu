-- Private rehearsal only. Assign a migration number after journal reconciliation.
CREATE TABLE brand_domain_claims (
  id uuid PRIMARY KEY,
  brand_id text NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  hostname text NOT NULL CHECK (hostname = lower(hostname) AND length(hostname) BETWEEN 5 AND 245),
  proof uuid NOT NULL UNIQUE,
  created_by text REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  generation bigint NOT NULL DEFAULT 0,
  checked_at timestamptz,
  recheck_at timestamptz,
  check_failed boolean NOT NULL DEFAULT false,
  routing_target text,
  zone_id text,
  provider_id text,
  ownership boolean NOT NULL DEFAULT false,
  routing boolean NOT NULL DEFAULT false,
  hostname_active boolean NOT NULL DEFAULT false,
  certificate_active boolean NOT NULL DEFAULT false,
  verified_until timestamptz,
  revoked_at timestamptz,
  revoked_by text REFERENCES users(id) ON DELETE SET NULL,
  CHECK (verified_until IS NULL OR
    (ownership AND routing AND hostname_active AND certificate_active
      AND routing_target IS NOT NULL AND zone_id IS NOT NULL AND provider_id IS NOT NULL
      AND revoked_at IS NULL AND checked_at IS NOT NULL
      AND verified_until <= checked_at + interval '5 minutes'))
);
-- Pending challenges never reserve a hostname against other agencies.
CREATE UNIQUE INDEX brand_domain_pending ON brand_domain_claims(brand_id,hostname)
  WHERE revoked_at IS NULL;
CREATE UNIQUE INDEX brand_domain_verified ON brand_domain_claims(hostname)
  WHERE verified_until IS NOT NULL;
CREATE INDEX brand_domain_due ON brand_domain_claims(recheck_at, id)
  WHERE recheck_at IS NOT NULL AND revoked_at IS NULL;

-- A successful insert claims one signed OAuth attempt before provider exchange.
CREATE TABLE brand_connection_receipts (
  state_hash text PRIMARY KEY,
  expires_at timestamptz NOT NULL
);
CREATE INDEX brand_connection_receipts_expiry ON brand_connection_receipts(expires_at);
