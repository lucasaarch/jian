-- Delegated access (including rooms) never establishes the owner's identity.
ALTER TABLE contacts DROP COLUMN can_approve,
  ADD COLUMN is_owner boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT contacts_owner_direct CHECK (NOT is_owner OR (scope = 'direct' AND status = 'approved'));
--> statement-breakpoint
CREATE UNIQUE INDEX contacts_one_owner ON contacts (profile_id) WHERE is_owner;
