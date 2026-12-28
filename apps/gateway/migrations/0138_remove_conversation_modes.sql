ALTER TABLE "sessions" DROP COLUMN "protection";
--> statement-breakpoint
DELETE FROM "gateway_settings" WHERE "key" = 'newChatProtection';
