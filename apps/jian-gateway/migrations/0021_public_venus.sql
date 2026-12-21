ALTER TABLE "jian"."conversations" ALTER COLUMN "protection" SET DEFAULT 'full';--> statement-breakpoint
UPDATE "jian"."conversations" SET "protection" = 'full' WHERE "protection" <> 'full';
