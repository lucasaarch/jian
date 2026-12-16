CREATE TYPE "jian"."turn_reasoning_effort" AS ENUM('none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra');--> statement-breakpoint
CREATE TABLE "jian"."conversation_run_settings" (
	"run_id" uuid PRIMARY KEY NOT NULL,
	"agent_name" text NOT NULL,
	"instructions" text NOT NULL,
	"max_output_tokens" integer,
	"temperature" double precision,
	"reasoning_effort" "jian"."turn_reasoning_effort",
	"fast" boolean,
	"title_prompt" text
);
--> statement-breakpoint
ALTER TABLE "jian"."conversation_run_settings" ADD CONSTRAINT "conversation_run_settings_run_id_conversation_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "jian"."conversation_runs"("id") ON DELETE cascade ON UPDATE no action;