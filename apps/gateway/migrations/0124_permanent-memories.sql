-- Temporary observations must never become permanent by losing their expiry.
DELETE FROM memories WHERE expires_at IS NOT NULL;
--> statement-breakpoint
ALTER TABLE memories DROP COLUMN expires_at;
