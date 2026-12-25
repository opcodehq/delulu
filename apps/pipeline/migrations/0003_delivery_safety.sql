-- Names the last change to a record, so activity is written only by the request
-- whose change landed. Two requests can share a timestamp, but not this.
ALTER TABLE content ADD COLUMN change_id TEXT;
ALTER TABLE docs ADD COLUMN change_id TEXT;

-- Repeating an unconfirmed send can be the first time it reaches Delulu, so it
-- must happen as the person who sent it.
ALTER TABLE deliveries ADD COLUMN sent_by TEXT NOT NULL DEFAULT '';
ALTER TABLE deliveries ADD COLUMN sent_by_user_id TEXT NOT NULL DEFAULT '';
