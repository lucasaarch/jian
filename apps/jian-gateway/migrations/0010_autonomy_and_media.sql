CREATE TYPE "jian"."conversation_media_origin" AS ENUM('received', 'generated');--> statement-breakpoint
CREATE TYPE "jian"."objective_status" AS ENUM('active', 'blocked', 'completed', 'cancelled');--> statement-breakpoint
CREATE TYPE "jian"."conversation_worker_status" AS ENUM('running', 'completed', 'cancelled', 'failed');--> statement-breakpoint
CREATE TABLE "jian"."conversation_media" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"agent_id" uuid NOT NULL,
	"conversation_id" uuid NOT NULL,
	"message_id" uuid,
	"part_index" integer,
	"tool_id" uuid,
	"origin" "jian"."conversation_media_origin" NOT NULL,
	"name" text NOT NULL,
	"mime_type" text NOT NULL,
	"bytes" integer NOT NULL,
	"content" "bytea",
	"transcript" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "conversation_media_received_part" UNIQUE("message_id","part_index"),
	CONSTRAINT "conversation_media_tool" UNIQUE("tool_id"),
	CONSTRAINT "conversation_media_storage" CHECK ((
      "jian"."conversation_media"."origin" = 'received' AND "jian"."conversation_media"."message_id" IS NOT NULL AND "jian"."conversation_media"."part_index" IS NOT NULL AND "jian"."conversation_media"."content" IS NULL
    ) OR (
      "jian"."conversation_media"."origin" = 'generated' AND "jian"."conversation_media"."tool_id" IS NOT NULL AND "jian"."conversation_media"."content" IS NOT NULL
    ))
);
--> statement-breakpoint
CREATE TABLE "jian"."conversation_objectives" (
	"tenant_id" text NOT NULL,
	"agent_id" uuid NOT NULL,
	"conversation_id" uuid PRIMARY KEY NOT NULL,
	"text" text NOT NULL,
	"status" "jian"."objective_status" DEFAULT 'active' NOT NULL,
	"note" text,
	"continuations" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "jian"."conversation_workers" (
	"id" uuid PRIMARY KEY NOT NULL,
	"run_id" uuid NOT NULL,
	"tool_id" uuid NOT NULL,
	"ordinal" integer NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"brief" text NOT NULL,
	"status" "jian"."conversation_worker_status" DEFAULT 'running' NOT NULL,
	"result" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "conversation_workers_tool" UNIQUE("run_id","tool_id","ordinal")
);
--> statement-breakpoint
CREATE TABLE "jian"."live_calls" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"agent_id" uuid NOT NULL,
	"conversation_id" uuid NOT NULL,
	"message_id" uuid NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"heartbeat_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ended_at" timestamp with time zone,
	"transcript" text DEFAULT '' NOT NULL,
	"summary" text,
	"summary_ready" boolean DEFAULT false NOT NULL,
	CONSTRAINT "live_calls_message_id_unique" UNIQUE("message_id")
);
--> statement-breakpoint
ALTER TABLE "jian"."conversation_messages" ADD COLUMN "live_delegated" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "jian"."conversation_run_settings" ADD COLUMN "objective_continuation" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "jian"."conversation_run_settings" ADD COLUMN "worker_reports_through" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "jian"."conversation_run_settings" ADD COLUMN "reference_context" text;--> statement-breakpoint
ALTER TABLE "jian"."conversation_run_settings" ADD COLUMN "queued_voice_message_id" uuid;--> statement-breakpoint
ALTER TABLE "jian"."conversations" ADD COLUMN "media_indexed" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "jian"."conversation_media" ADD CONSTRAINT "conversation_media_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "jian"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jian"."conversation_media" ADD CONSTRAINT "conversation_media_message_id_conversation_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "jian"."conversation_messages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jian"."conversation_media" ADD CONSTRAINT "conversation_media_tenant_id_agent_id_conversation_id_conversations_tenant_id_agent_id_id_fk" FOREIGN KEY ("tenant_id","agent_id","conversation_id") REFERENCES "jian"."conversations"("tenant_id","agent_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jian"."conversation_objectives" ADD CONSTRAINT "conversation_objectives_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "jian"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jian"."conversation_objectives" ADD CONSTRAINT "conversation_objectives_tenant_id_agent_id_conversation_id_conversations_tenant_id_agent_id_id_fk" FOREIGN KEY ("tenant_id","agent_id","conversation_id") REFERENCES "jian"."conversations"("tenant_id","agent_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jian"."conversation_workers" ADD CONSTRAINT "conversation_workers_run_id_conversation_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "jian"."conversation_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jian"."live_calls" ADD CONSTRAINT "live_calls_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "jian"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jian"."live_calls" ADD CONSTRAINT "live_calls_message_id_conversation_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "jian"."conversation_messages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jian"."live_calls" ADD CONSTRAINT "live_calls_tenant_id_agent_id_conversation_id_conversations_tenant_id_agent_id_id_fk" FOREIGN KEY ("tenant_id","agent_id","conversation_id") REFERENCES "jian"."conversations"("tenant_id","agent_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "conversation_media_scope_date" ON "jian"."conversation_media" USING btree ("tenant_id","agent_id","conversation_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "live_calls_active_tenant" ON "jian"."live_calls" USING btree ("tenant_id") WHERE "jian"."live_calls"."ended_at" IS NULL;