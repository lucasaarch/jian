ALTER TABLE "jian"."conversation_runs" ADD COLUMN "context_activity_summary" text;--> statement-breakpoint
ALTER TABLE "jian"."conversation_runs" ADD COLUMN "context_activity_through_step" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
UPDATE "jian"."conversation_runs" AS runs
SET "context_activity_summary" = settings."context_activity_summary",
    "context_activity_through_step" = settings."context_activity_through_step"
FROM "jian"."conversation_run_settings" AS settings
WHERE settings."run_id" = runs."id"
  AND settings."context_activity_summary" IS NOT NULL
  AND settings."context_activity_through_step" > 0;
