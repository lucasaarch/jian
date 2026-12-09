-- This is the agent's durable identity; child profile_id columns will be retired in later migrations.
ALTER TABLE "profiles" RENAME TO "agents";
--> statement-breakpoint
ALTER INDEX "profiles_pkey" RENAME TO "agents_pkey";
--> statement-breakpoint
-- Old profile avatars may be image URLs or data URLs. Agents now use serialized 3D bot avatars.
UPDATE "agents"
SET "avatar" = NULL
WHERE "avatar" IS NOT NULL AND "avatar" NOT LIKE 'bot:%';
--> statement-breakpoint
ALTER TABLE "agents"
ADD CONSTRAINT "agents_avatar_is_bot"
CHECK ("avatar" IS NULL OR "avatar" LIKE 'bot:%');
