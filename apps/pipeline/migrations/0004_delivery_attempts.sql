-- What the person asked for, to recognise the same attempt again whatever else
-- has changed since, such as the title or the connected accounts.
ALTER TABLE deliveries ADD COLUMN input TEXT NOT NULL DEFAULT '';
-- Times the request went to Delulu. One refusal is final only if it was alone.
ALTER TABLE deliveries ADD COLUMN attempts INTEGER NOT NULL DEFAULT 1;
