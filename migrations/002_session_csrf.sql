ALTER TABLE sessions
  ADD COLUMN IF NOT EXISTS csrf_token_hash TEXT;

-- No authenticated sessions existed before this migration. Invalidate any
-- legacy rows so the new CSRF invariant can be enforced without backfilling secrets.
DELETE FROM sessions;

ALTER TABLE sessions
  ALTER COLUMN csrf_token_hash SET NOT NULL;
