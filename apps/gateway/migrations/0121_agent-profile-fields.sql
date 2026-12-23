ALTER TABLE "profiles" DROP COLUMN "summary";
--> statement-breakpoint
UPDATE "profiles"
SET "identity" = "identity" - 'boundaries'
WHERE "identity" ? 'boundaries';
--> statement-breakpoint
-- Runs read their frozen profile from this document. Keep the version and its other settings.
UPDATE "profile_revisions"
SET "document" = ("document" - 'summary') #- '{identity,boundaries}'
WHERE "document" ? 'summary' OR ("document" -> 'identity') ? 'boundaries';
