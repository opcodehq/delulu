-- These describe the outcome of an external business effect. Durable Objects
-- remain the sole queue, alarm and single-flight authority; there is no SQL lease.
ALTER TABLE message_deliveries ADD COLUMN delivery_attempt_id uuid;
ALTER TABLE message_deliveries ADD COLUMN delivery_started_at timestamptz;
ALTER TABLE message_deliveries ADD COLUMN delivery_outcome text CHECK (delivery_outcome IN ('started', 'unknown', 'rejected', 'succeeded'));
