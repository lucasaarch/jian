CREATE TYPE "jian"."background_job_kind" AS ENUM('schedule', 'channel');--> statement-breakpoint
CREATE TYPE "jian"."background_job_state" AS ENUM('queued', 'running', 'succeeded', 'failed');--> statement-breakpoint
CREATE TYPE "jian"."channel_connection_state" AS ENUM('disconnected', 'connecting', 'qr', 'connected', 'error');--> statement-breakpoint
CREATE TYPE "jian"."channel_kind" AS ENUM('whatsapp', 'telegram');--> statement-breakpoint
CREATE TYPE "jian"."contact_status" AS ENUM('pending', 'approved', 'blocked');--> statement-breakpoint
CREATE TABLE "jian"."agent_schedules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" text NOT NULL,
	"agent_id" uuid NOT NULL,
	"name" text NOT NULL,
	"instruction" text NOT NULL,
	"conversation_id" uuid,
	"provider" "jian"."provider_kind",
	"account_id" uuid,
	"model_id" text,
	"scheduled_at" timestamp with time zone,
	"cron" text,
	"time_zone" text NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"next_run_at" timestamp with time zone,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_schedules_timing" CHECK (("jian"."agent_schedules"."scheduled_at" IS NULL) <> ("jian"."agent_schedules"."cron" IS NULL))
);
--> statement-breakpoint
CREATE TABLE "jian"."background_jobs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" text NOT NULL,
	"agent_id" uuid NOT NULL,
	"kind" "jian"."background_job_kind" NOT NULL,
	"subject_id" uuid NOT NULL,
	"due_at" timestamp with time zone NOT NULL,
	"manual" boolean DEFAULT false NOT NULL,
	"state" "jian"."background_job_state" DEFAULT 'queued' NOT NULL,
	"next_check_at" timestamp with time zone DEFAULT now() NOT NULL,
	"lease_id" uuid,
	"lease_until" timestamp with time zone,
	"conversation_id" uuid,
	"conversation_run_id" uuid,
	"prompt" text NOT NULL,
	"reference_context" text,
	"provider" "jian"."provider_kind",
	"account_id" uuid,
	"model_id" text,
	"job_error" text,
	"result_text" text,
	"reasoning_effort" "jian"."turn_reasoning_effort",
	"fast" boolean,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	CONSTRAINT "background_jobs_tenant_id" UNIQUE("tenant_id","id")
);
--> statement-breakpoint
CREATE TABLE "jian"."channel_contacts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" text NOT NULL,
	"agent_id" uuid NOT NULL,
	"channel_id" uuid NOT NULL,
	"chat_id" text NOT NULL,
	"display_name" text,
	"handle" text,
	"scope" text NOT NULL,
	"status" "jian"."contact_status" DEFAULT 'pending' NOT NULL,
	"ai_replies" boolean DEFAULT true NOT NULL,
	"owner" boolean DEFAULT false NOT NULL,
	"person_id" uuid,
	"conversation_id" uuid,
	"avatar" text,
	"avatar_checked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "channel_contacts_chat" UNIQUE("channel_id","chat_id")
);
--> statement-breakpoint
CREATE TABLE "jian"."channel_inbox" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"channel_id" uuid NOT NULL,
	"contact_id" uuid NOT NULL,
	"external_id" text NOT NULL,
	"body" text NOT NULL,
	"attachment" "bytea",
	"prepared_content" "bytea",
	"reply_requested" boolean NOT NULL,
	"delivery_state" text,
	"delivery_started_at" timestamp with time zone,
	"job_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "channel_inbox_external_id" UNIQUE("channel_id","external_id"),
	CONSTRAINT "channel_inbox_job" UNIQUE("job_id")
);
--> statement-breakpoint
CREATE TABLE "jian"."communication_connections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" text NOT NULL,
	"agent_id" uuid NOT NULL,
	"type" "jian"."channel_kind" NOT NULL,
	"personal" boolean DEFAULT false NOT NULL,
	"label" text,
	"address" text,
	"enabled" boolean DEFAULT true NOT NULL,
	"allow_all_contacts" boolean DEFAULT false NOT NULL,
	"desired" boolean DEFAULT true NOT NULL,
	"connection" "jian"."channel_connection_state" DEFAULT 'connecting' NOT NULL,
	"error" text,
	"qr" "bytea",
	"secret" "bytea",
	"generation" uuid DEFAULT gen_random_uuid() NOT NULL,
	"lease_id" uuid,
	"lease_until" timestamp with time zone,
	"next_connect_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_channels_kind" UNIQUE("tenant_id","agent_id","type","personal"),
	CONSTRAINT "agent_channels_tenant_agent_id" UNIQUE("tenant_id","agent_id","id"),
	CONSTRAINT "agent_channels_personal_whatsapp" CHECK (NOT "jian"."communication_connections"."personal" OR "jian"."communication_connections"."type" = 'whatsapp')
);
--> statement-breakpoint
CREATE TABLE "jian"."linked_whatsapp_keys" (
	"channel_id" uuid NOT NULL,
	"category" text NOT NULL,
	"key_id" text NOT NULL,
	"value" "bytea" NOT NULL,
	CONSTRAINT "linked_whatsapp_keys_channel_id_category_key_id_pk" PRIMARY KEY("channel_id","category","key_id")
);
--> statement-breakpoint
CREATE TABLE "jian"."mcp_oauth_sessions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"name" text NOT NULL,
	"data" "bytea" NOT NULL,
	"connected" boolean DEFAULT false NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "mcp_oauth_sessions_name" UNIQUE("tenant_id","name")
);
--> statement-breakpoint
CREATE TABLE "jian"."personal_chats" (
	"channel_id" uuid NOT NULL,
	"chat_id" text NOT NULL,
	"name" text,
	"name_priority" integer DEFAULT 0 NOT NULL,
	"archived" boolean,
	"unread" integer,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "personal_chats_channel_id_chat_id_pk" PRIMARY KEY("channel_id","chat_id")
);
--> statement-breakpoint
CREATE TABLE "jian"."personal_messages" (
	"channel_id" uuid NOT NULL,
	"chat_id" text NOT NULL,
	"provider_id" text NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"from_me" boolean NOT NULL,
	"content" "bytea" NOT NULL,
	CONSTRAINT "personal_messages_channel_id_chat_id_provider_id_pk" PRIMARY KEY("channel_id","chat_id","provider_id")
);
--> statement-breakpoint
ALTER TABLE "jian"."conversation_messages" ADD COLUMN "reference_only" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "jian"."conversations" ADD COLUMN "channel" text;--> statement-breakpoint
ALTER TABLE "jian"."conversations" ADD COLUMN "channel_provider" "jian"."provider_kind";--> statement-breakpoint
ALTER TABLE "jian"."conversations" ADD COLUMN "channel_account_id" uuid;--> statement-breakpoint
ALTER TABLE "jian"."conversations" ADD COLUMN "channel_model_id" text;--> statement-breakpoint
ALTER TABLE "jian"."conversations" ADD COLUMN "channel_effort" "jian"."turn_reasoning_effort";--> statement-breakpoint
ALTER TABLE "jian"."conversations" ADD COLUMN "channel_fast" boolean;--> statement-breakpoint
ALTER TABLE "jian"."agent_schedules" ADD CONSTRAINT "agent_schedules_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "jian"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jian"."agent_schedules" ADD CONSTRAINT "agent_schedules_tenant_id_agent_id_agents_tenant_id_id_fk" FOREIGN KEY ("tenant_id","agent_id") REFERENCES "jian"."agents"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jian"."background_jobs" ADD CONSTRAINT "background_jobs_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "jian"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jian"."background_jobs" ADD CONSTRAINT "background_jobs_tenant_id_agent_id_agents_tenant_id_id_fk" FOREIGN KEY ("tenant_id","agent_id") REFERENCES "jian"."agents"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jian"."channel_contacts" ADD CONSTRAINT "channel_contacts_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "jian"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jian"."channel_contacts" ADD CONSTRAINT "channel_contacts_tenant_id_agent_id_channel_id_communication_connections_tenant_id_agent_id_id_fk" FOREIGN KEY ("tenant_id","agent_id","channel_id") REFERENCES "jian"."communication_connections"("tenant_id","agent_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jian"."channel_inbox" ADD CONSTRAINT "channel_inbox_channel_id_communication_connections_id_fk" FOREIGN KEY ("channel_id") REFERENCES "jian"."communication_connections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jian"."channel_inbox" ADD CONSTRAINT "channel_inbox_contact_id_channel_contacts_id_fk" FOREIGN KEY ("contact_id") REFERENCES "jian"."channel_contacts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jian"."channel_inbox" ADD CONSTRAINT "channel_inbox_job_id_background_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "jian"."background_jobs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jian"."communication_connections" ADD CONSTRAINT "communication_connections_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "jian"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jian"."communication_connections" ADD CONSTRAINT "communication_connections_tenant_id_agent_id_agents_tenant_id_id_fk" FOREIGN KEY ("tenant_id","agent_id") REFERENCES "jian"."agents"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jian"."linked_whatsapp_keys" ADD CONSTRAINT "linked_whatsapp_keys_channel_id_communication_connections_id_fk" FOREIGN KEY ("channel_id") REFERENCES "jian"."communication_connections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jian"."mcp_oauth_sessions" ADD CONSTRAINT "mcp_oauth_sessions_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "jian"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jian"."personal_chats" ADD CONSTRAINT "personal_chats_channel_id_communication_connections_id_fk" FOREIGN KEY ("channel_id") REFERENCES "jian"."communication_connections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jian"."personal_messages" ADD CONSTRAINT "personal_messages_channel_id_communication_connections_id_fk" FOREIGN KEY ("channel_id") REFERENCES "jian"."communication_connections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "agent_schedules_agent" ON "jian"."agent_schedules" USING btree ("tenant_id","agent_id");--> statement-breakpoint
CREATE INDEX "agent_schedules_due" ON "jian"."agent_schedules" USING btree ("next_run_at") WHERE "jian"."agent_schedules"."enabled";--> statement-breakpoint
CREATE INDEX "background_jobs_due" ON "jian"."background_jobs" USING btree ("next_check_at","lease_until") WHERE "jian"."background_jobs"."state" IN ('queued', 'running');--> statement-breakpoint
CREATE INDEX "background_jobs_subject" ON "jian"."background_jobs" USING btree ("tenant_id","kind","subject_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "background_jobs_schedule_due" ON "jian"."background_jobs" USING btree ("tenant_id","subject_id","due_at") WHERE "jian"."background_jobs"."kind" = 'schedule' AND NOT "jian"."background_jobs"."manual";--> statement-breakpoint
CREATE INDEX "channel_contacts_agent" ON "jian"."channel_contacts" USING btree ("tenant_id","agent_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "channel_contacts_owner" ON "jian"."channel_contacts" USING btree ("tenant_id","agent_id") WHERE "jian"."channel_contacts"."owner";--> statement-breakpoint
CREATE INDEX "channel_inbox_contact_order" ON "jian"."channel_inbox" USING btree ("contact_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "agent_channels_telegram_bot" ON "jian"."communication_connections" USING btree ("address") WHERE "jian"."communication_connections"."type" = 'telegram';--> statement-breakpoint
CREATE INDEX "agent_channels_connect" ON "jian"."communication_connections" USING btree ("next_connect_at") WHERE "jian"."communication_connections"."desired";--> statement-breakpoint
CREATE INDEX "mcp_oauth_sessions_expiry" ON "jian"."mcp_oauth_sessions" USING btree ("expires_at") WHERE NOT "jian"."mcp_oauth_sessions"."connected";--> statement-breakpoint
CREATE INDEX "personal_messages_recent" ON "jian"."personal_messages" USING btree ("channel_id","occurred_at");--> statement-breakpoint
CREATE INDEX "personal_messages_chat_recent" ON "jian"."personal_messages" USING btree ("channel_id","chat_id","occurred_at");