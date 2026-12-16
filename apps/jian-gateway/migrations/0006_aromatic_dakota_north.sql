CREATE TYPE "jian"."conversation_protection" AS ENUM('auto', 'full');--> statement-breakpoint
CREATE TYPE "jian"."conversation_role" AS ENUM('system', 'user', 'assistant', 'tool');--> statement-breakpoint
CREATE TYPE "jian"."turn_status" AS ENUM('running', 'completed', 'failed', 'interrupted');--> statement-breakpoint
ALTER TYPE "jian"."gateway_change_resource" ADD VALUE 'conversations';--> statement-breakpoint
ALTER TYPE "jian"."gateway_change_resource" ADD VALUE 'usage';--> statement-breakpoint
CREATE TABLE "jian"."conversation_messages" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"conversation_id" uuid NOT NULL,
	"run_id" uuid,
	"sequence" integer NOT NULL,
	"role" "jian"."conversation_role" NOT NULL,
	"text" text,
	"parts" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"in_progress" boolean DEFAULT false NOT NULL,
	CONSTRAINT "conversation_messages_sequence" UNIQUE("tenant_id","conversation_id","sequence"),
	CONSTRAINT "conversation_messages_content" CHECK (num_nonnulls("jian"."conversation_messages"."text", "jian"."conversation_messages"."parts") = 1)
);
--> statement-breakpoint
CREATE TABLE "jian"."conversation_run_events" (
	"run_id" uuid NOT NULL,
	"sequence" integer NOT NULL,
	"event" jsonb NOT NULL,
	CONSTRAINT "conversation_run_events_run_id_sequence_pk" PRIMARY KEY("run_id","sequence")
);
--> statement-breakpoint
CREATE TABLE "jian"."conversation_run_inputs" (
	"run_id" uuid NOT NULL,
	"id" uuid NOT NULL,
	"sequence" integer NOT NULL,
	"text" text NOT NULL,
	"consumed_at" timestamp with time zone,
	CONSTRAINT "conversation_run_inputs_run_id_id_pk" PRIMARY KEY("run_id","id"),
	CONSTRAINT "conversation_run_inputs_sequence" UNIQUE("run_id","sequence")
);
--> statement-breakpoint
CREATE TABLE "jian"."conversation_runs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"agent_id" uuid NOT NULL,
	"conversation_id" uuid NOT NULL,
	"request_id" uuid NOT NULL,
	"request_fingerprint" text NOT NULL,
	"status" "jian"."turn_status" DEFAULT 'running' NOT NULL,
	"provider" "jian"."provider_kind" NOT NULL,
	"account_id" uuid NOT NULL,
	"model_id" text NOT NULL,
	"owner_id" uuid NOT NULL,
	"lease_until" timestamp with time zone NOT NULL,
	"cancel_requested_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	"input_tokens" integer,
	"context_input_tokens" integer,
	"output_tokens" integer,
	"total_tokens" integer,
	"cached_input_tokens" integer,
	"cost_usd" double precision,
	CONSTRAINT "conversation_runs_request" UNIQUE("tenant_id","agent_id","request_id")
);
--> statement-breakpoint
CREATE TABLE "jian"."conversation_turn_cancellations" (
	"tenant_id" text NOT NULL,
	"agent_id" uuid NOT NULL,
	"request_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "conversation_turn_cancellations_tenant_id_agent_id_request_id_pk" PRIMARY KEY("tenant_id","agent_id","request_id")
);
--> statement-breakpoint
CREATE TABLE "jian"."conversations" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"agent_id" uuid NOT NULL,
	"title" text,
	"protection" "jian"."conversation_protection" DEFAULT 'auto' NOT NULL,
	"sources" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"archived_at" timestamp with time zone,
	"last_completed_at" timestamp with time zone,
	CONSTRAINT "conversations_tenant_id_unique" UNIQUE("tenant_id","id"),
	CONSTRAINT "conversations_agent_id_unique" UNIQUE("tenant_id","agent_id","id")
);
--> statement-breakpoint
ALTER TABLE "jian"."gateway_change_events" ADD COLUMN "agent_id" uuid;--> statement-breakpoint
ALTER TABLE "jian"."gateway_change_events" ADD COLUMN "notice" text;--> statement-breakpoint
ALTER TABLE "jian"."conversation_messages" ADD CONSTRAINT "conversation_messages_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "jian"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jian"."conversation_messages" ADD CONSTRAINT "conversation_messages_run_id_conversation_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "jian"."conversation_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jian"."conversation_messages" ADD CONSTRAINT "conversation_messages_tenant_id_conversation_id_conversations_tenant_id_id_fk" FOREIGN KEY ("tenant_id","conversation_id") REFERENCES "jian"."conversations"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jian"."conversation_run_events" ADD CONSTRAINT "conversation_run_events_run_id_conversation_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "jian"."conversation_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jian"."conversation_run_inputs" ADD CONSTRAINT "conversation_run_inputs_run_id_conversation_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "jian"."conversation_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jian"."conversation_runs" ADD CONSTRAINT "conversation_runs_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "jian"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jian"."conversation_runs" ADD CONSTRAINT "conversation_runs_tenant_id_agent_id_conversation_id_conversations_tenant_id_agent_id_id_fk" FOREIGN KEY ("tenant_id","agent_id","conversation_id") REFERENCES "jian"."conversations"("tenant_id","agent_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jian"."conversation_turn_cancellations" ADD CONSTRAINT "conversation_turn_cancellations_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "jian"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jian"."conversation_turn_cancellations" ADD CONSTRAINT "conversation_turn_cancellations_tenant_id_agent_id_agents_tenant_id_id_fk" FOREIGN KEY ("tenant_id","agent_id") REFERENCES "jian"."agents"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jian"."conversations" ADD CONSTRAINT "conversations_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "jian"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jian"."conversations" ADD CONSTRAINT "conversations_tenant_id_agent_id_agents_tenant_id_id_fk" FOREIGN KEY ("tenant_id","agent_id") REFERENCES "jian"."agents"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "conversation_messages_run" ON "jian"."conversation_messages" USING btree ("run_id");--> statement-breakpoint
CREATE UNIQUE INDEX "conversation_runs_active" ON "jian"."conversation_runs" USING btree ("tenant_id","conversation_id") WHERE "jian"."conversation_runs"."status" = 'running';--> statement-breakpoint
CREATE INDEX "conversation_runs_conversation" ON "jian"."conversation_runs" USING btree ("tenant_id","conversation_id","created_at");--> statement-breakpoint
CREATE INDEX "conversation_runs_usage" ON "jian"."conversation_runs" USING btree ("tenant_id","created_at") WHERE "jian"."conversation_runs"."status" = 'completed';--> statement-breakpoint
CREATE INDEX "conversation_runs_expiry" ON "jian"."conversation_runs" USING btree ("lease_until") WHERE "jian"."conversation_runs"."status" = 'running';--> statement-breakpoint
CREATE INDEX "conversation_turn_cancellations_created" ON "jian"."conversation_turn_cancellations" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "conversations_agent_updated" ON "jian"."conversations" USING btree ("tenant_id","agent_id","updated_at","id");