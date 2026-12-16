ALTER TABLE "jian"."conversations" ADD COLUMN "context_summary" text;--> statement-breakpoint
ALTER TABLE "jian"."conversations" ADD COLUMN "context_summary_through_sequence" integer;--> statement-breakpoint
ALTER TABLE "jian"."conversations" ADD COLUMN "context_summarized_at" timestamp with time zone;