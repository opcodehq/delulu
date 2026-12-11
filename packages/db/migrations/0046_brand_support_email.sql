-- Optional reply address for email an agency's clients receive. The sending
-- address remains the product's verified sender; only replies are routed here.
ALTER TABLE brands ADD COLUMN support_email text
  CHECK (support_email IS NULL OR (
    char_length(support_email) <= 254
    AND support_email ~ '^[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$'
  ));

-- An agency invitation is addressed to an email that may not have an account
-- yet. Every other delivery still names its recipient user. Existing rows all
-- carry a user, so the constraint is enforced for new rows without a rescan.
ALTER TABLE message_deliveries ALTER COLUMN user_id DROP NOT NULL;
ALTER TABLE message_deliveries ADD CONSTRAINT message_deliveries_recipient_check
  CHECK (user_id IS NOT NULL OR COALESCE(metadata->'audience'->>'kind' = 'agency_invitation', false)) NOT VALID;
