UPDATE "profiles"
SET "context_policy" = "context_policy" - 'compactAt'
WHERE "context_policy" ? 'compactAt';
--> statement-breakpoint
UPDATE "profile_revisions"
SET "document" = "document" #- '{contextPolicy,compactAt}'
WHERE ("document" -> 'contextPolicy') ? 'compactAt';
--> statement-breakpoint
UPDATE "runs"
SET "context_policy" = "context_policy" - 'compactAt'
WHERE "context_policy" ? 'compactAt';
