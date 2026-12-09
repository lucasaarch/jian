ALTER TABLE "agents" RENAME COLUMN "summary" TO "description";
--> statement-breakpoint
ALTER TABLE "agents" ADD COLUMN "role" text;
--> statement-breakpoint
ALTER TABLE "agents" ADD COLUMN "archived_at" timestamp with time zone;
