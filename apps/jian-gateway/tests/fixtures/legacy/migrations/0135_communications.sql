CREATE TABLE "agent_groups" (
	"tenant_id" text NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"agent_ids" uuid[] NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "group_messages" (
	"tenant_id" text NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"group_id" uuid NOT NULL,
	"request_id" uuid NOT NULL,
	"agent_id" uuid,
	"seq" bigserial NOT NULL,
	"text" text NOT NULL,
	"status" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "schedule_runs" ADD COLUMN "status" text DEFAULT 'queued' NOT NULL;--> statement-breakpoint
ALTER TABLE "schedule_runs" ADD COLUMN "input" jsonb;--> statement-breakpoint
ALTER TABLE "schedule_runs" ADD COLUMN "conversation_id" uuid;--> statement-breakpoint
ALTER TABLE "schedule_runs" ADD COLUMN "lease_owner" text;--> statement-breakpoint
ALTER TABLE "schedule_runs" ADD COLUMN "lease_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "schedule_runs" ADD COLUMN "started_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "schedule_runs" ADD COLUMN "completed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "schedule_runs" ADD COLUMN "attempts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_groups" ADD CONSTRAINT "agent_groups_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "group_messages" ADD CONSTRAINT "group_messages_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "group_messages" ADD CONSTRAINT "group_messages_group_id_agent_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."agent_groups"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "agent_groups_recent" ON "agent_groups" USING btree ("tenant_id","updated_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "group_messages_history" ON "group_messages" USING btree ("tenant_id","group_id","seq" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "group_message_request" ON "group_messages" USING btree ("group_id","request_id","agent_id");--> statement-breakpoint
CREATE UNIQUE INDEX "group_owner_request" ON "group_messages" USING btree ("group_id","request_id") WHERE "group_messages"."agent_id" IS NULL;--> statement-breakpoint
CREATE INDEX "schedule_runs_claim" ON "schedule_runs" USING btree ("created_at") WHERE "schedule_runs"."status" IN ('queued', 'running');
--> statement-breakpoint
-- Imported history records consumed occurrences. Never enqueue them during an upgrade.
UPDATE schedule_runs SET status = CASE WHEN error IS NULL AND run_id IS NOT NULL THEN 'succeeded' ELSE 'failed' END,
completed_at = created_at WHERE input IS NULL;
