CREATE TYPE "jian"."conversation_tool_status" AS ENUM('pending', 'running', 'done');--> statement-breakpoint
CREATE TYPE "jian"."skill_source" AS ENUM('imported', 'agent', 'owner');--> statement-breakpoint
CREATE TABLE "jian"."agent_memories" (
	"tenant_id" text NOT NULL,
	"agent_id" uuid NOT NULL,
	"key" text NOT NULL,
	"content" text NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"source_conversation_id" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone,
	CONSTRAINT "agent_memories_tenant_id_agent_id_key_pk" PRIMARY KEY("tenant_id","agent_id","key")
);
--> statement-breakpoint
CREATE TABLE "jian"."agent_memory_links" (
	"tenant_id" text NOT NULL,
	"agent_id" uuid NOT NULL,
	"first_key" text NOT NULL,
	"second_key" text NOT NULL,
	CONSTRAINT "agent_memory_links_tenant_id_agent_id_first_key_second_key_pk" PRIMARY KEY("tenant_id","agent_id","first_key","second_key")
);
--> statement-breakpoint
CREATE TABLE "jian"."cloud_gateway_links" (
	"tenant_id" text PRIMARY KEY NOT NULL,
	"credential" "bytea" NOT NULL
);
--> statement-breakpoint
CREATE TABLE "jian"."conversation_tool_calls" (
	"id" uuid PRIMARY KEY NOT NULL,
	"run_id" uuid NOT NULL,
	"draft_id" uuid NOT NULL,
	"step" integer NOT NULL,
	"position" integer NOT NULL,
	"text_offset" integer NOT NULL,
	"call_id" text NOT NULL,
	"name" text NOT NULL,
	"input" jsonb NOT NULL,
	"status" "jian"."conversation_tool_status" DEFAULT 'pending' NOT NULL,
	"browser_deadline" timestamp with time zone,
	"browser_claimed_at" timestamp with time zone,
	"output" jsonb,
	"is_error" boolean DEFAULT false NOT NULL,
	CONSTRAINT "conversation_tool_calls_position" UNIQUE("draft_id","step","position")
);
--> statement-breakpoint
CREATE TABLE "jian"."disabled_agent_skills" (
	"tenant_id" text NOT NULL,
	"agent_id" uuid NOT NULL,
	"name" text NOT NULL,
	CONSTRAINT "disabled_agent_skills_tenant_id_agent_id_name_pk" PRIMARY KEY("tenant_id","agent_id","name")
);
--> statement-breakpoint
CREATE TABLE "jian"."mcp_connections" (
	"tenant_id" text NOT NULL,
	"name" text NOT NULL,
	"transport" text NOT NULL,
	"official_plugin" text,
	"options" "bytea" NOT NULL,
	CONSTRAINT "mcp_connections_tenant_id_name_pk" PRIMARY KEY("tenant_id","name")
);
--> statement-breakpoint
CREATE TABLE "jian"."web_search_connections" (
	"tenant_id" text NOT NULL,
	"provider" "jian"."default_search_provider" NOT NULL,
	"credential" "bytea" NOT NULL,
	CONSTRAINT "web_search_connections_tenant_id_provider_pk" PRIMARY KEY("tenant_id","provider")
);
--> statement-breakpoint
CREATE TABLE "jian"."workspace_skill_revisions" (
	"tenant_id" text NOT NULL,
	"name" text NOT NULL,
	"version" integer NOT NULL,
	"description" text NOT NULL,
	"instructions" text NOT NULL,
	"available" boolean NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "workspace_skill_revisions_tenant_id_name_version_pk" PRIMARY KEY("tenant_id","name","version")
);
--> statement-breakpoint
CREATE TABLE "jian"."workspace_skills" (
	"tenant_id" text NOT NULL,
	"name" text NOT NULL,
	"description" text NOT NULL,
	"instructions" text NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"available" boolean DEFAULT true NOT NULL,
	"source" "jian"."skill_source" NOT NULL,
	"author_agent_id" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "workspace_skills_tenant_id_name_pk" PRIMARY KEY("tenant_id","name")
);
--> statement-breakpoint
ALTER TABLE "jian"."agents" ADD COLUMN "instructions_version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "jian"."agents" ADD COLUMN "memory_version" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "jian"."conversation_run_settings" ADD COLUMN "inspector_browser" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "jian"."conversation_run_settings" ADD COLUMN "cloud_credential" "bytea";--> statement-breakpoint
ALTER TABLE "jian"."agent_memories" ADD CONSTRAINT "agent_memories_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "jian"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jian"."agent_memories" ADD CONSTRAINT "agent_memories_source_conversation_id_conversations_id_fk" FOREIGN KEY ("source_conversation_id") REFERENCES "jian"."conversations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jian"."agent_memories" ADD CONSTRAINT "agent_memories_tenant_id_agent_id_agents_tenant_id_id_fk" FOREIGN KEY ("tenant_id","agent_id") REFERENCES "jian"."agents"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jian"."agent_memory_links" ADD CONSTRAINT "agent_memory_links_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "jian"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jian"."agent_memory_links" ADD CONSTRAINT "agent_memory_links_tenant_id_agent_id_first_key_agent_memories_tenant_id_agent_id_key_fk" FOREIGN KEY ("tenant_id","agent_id","first_key") REFERENCES "jian"."agent_memories"("tenant_id","agent_id","key") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jian"."agent_memory_links" ADD CONSTRAINT "agent_memory_links_tenant_id_agent_id_second_key_agent_memories_tenant_id_agent_id_key_fk" FOREIGN KEY ("tenant_id","agent_id","second_key") REFERENCES "jian"."agent_memories"("tenant_id","agent_id","key") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jian"."cloud_gateway_links" ADD CONSTRAINT "cloud_gateway_links_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "jian"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jian"."conversation_tool_calls" ADD CONSTRAINT "conversation_tool_calls_run_id_conversation_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "jian"."conversation_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jian"."conversation_tool_calls" ADD CONSTRAINT "conversation_tool_calls_draft_id_conversation_messages_id_fk" FOREIGN KEY ("draft_id") REFERENCES "jian"."conversation_messages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jian"."disabled_agent_skills" ADD CONSTRAINT "disabled_agent_skills_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "jian"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jian"."disabled_agent_skills" ADD CONSTRAINT "disabled_agent_skills_tenant_id_agent_id_agents_tenant_id_id_fk" FOREIGN KEY ("tenant_id","agent_id") REFERENCES "jian"."agents"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jian"."disabled_agent_skills" ADD CONSTRAINT "disabled_agent_skills_tenant_id_name_workspace_skills_tenant_id_name_fk" FOREIGN KEY ("tenant_id","name") REFERENCES "jian"."workspace_skills"("tenant_id","name") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jian"."mcp_connections" ADD CONSTRAINT "mcp_connections_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "jian"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jian"."web_search_connections" ADD CONSTRAINT "web_search_connections_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "jian"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jian"."workspace_skill_revisions" ADD CONSTRAINT "workspace_skill_revisions_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "jian"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jian"."workspace_skill_revisions" ADD CONSTRAINT "workspace_skill_revisions_tenant_id_name_workspace_skills_tenant_id_name_fk" FOREIGN KEY ("tenant_id","name") REFERENCES "jian"."workspace_skills"("tenant_id","name") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jian"."workspace_skills" ADD CONSTRAINT "workspace_skills_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "jian"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jian"."workspace_skills" ADD CONSTRAINT "workspace_skills_author_agent_id_agents_id_fk" FOREIGN KEY ("author_agent_id") REFERENCES "jian"."agents"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "agent_memories_recent" ON "jian"."agent_memories" USING btree ("tenant_id","agent_id","updated_at");--> statement-breakpoint
CREATE INDEX "conversation_tool_calls_run" ON "jian"."conversation_tool_calls" USING btree ("run_id");