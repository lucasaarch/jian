ALTER TABLE "agents" DROP CONSTRAINT "agents_avatar_is_bot";--> statement-breakpoint
ALTER TABLE "agents" ADD CONSTRAINT "agents_avatar_format" CHECK ("agents"."avatar" IS NULL OR "agents"."avatar" LIKE 'bot:%' OR (octet_length("agents"."avatar") <= 100000 AND "agents"."avatar" ~ '^data:image/(jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$'));
