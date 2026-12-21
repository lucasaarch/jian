CREATE TYPE "jian"."conversation_artifact_type" AS ENUM('html', 'react', 'markdown', 'svg', 'mermaid');--> statement-breakpoint
CREATE TYPE "jian"."conversation_artifact_visibility" AS ENUM('private', 'public');--> statement-breakpoint
CREATE TABLE "jian"."conversation_artifact_versions" (
	"artifact_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"tool_id" uuid NOT NULL,
	"content" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "conversation_artifact_versions_artifact_id_version_pk" PRIMARY KEY("artifact_id","version"),
	CONSTRAINT "conversation_artifact_versions_tool_id_unique" UNIQUE("tool_id"),
	CONSTRAINT "conversation_artifact_versions_number_positive" CHECK ("jian"."conversation_artifact_versions"."version" >= 1),
	CONSTRAINT "conversation_artifact_versions_content_size" CHECK (length("jian"."conversation_artifact_versions"."content") BETWEEN 1 AND 400000)
);
--> statement-breakpoint
CREATE TABLE "jian"."conversation_artifacts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"agent_id" uuid NOT NULL,
	"conversation_id" uuid NOT NULL,
	"source_tool_id" uuid NOT NULL,
	"title" text NOT NULL,
	"type" "jian"."conversation_artifact_type" NOT NULL,
	"visibility" "jian"."conversation_artifact_visibility" DEFAULT 'private' NOT NULL,
	"public_token" text,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "conversation_artifacts_source_tool_id_unique" UNIQUE("source_tool_id"),
	CONSTRAINT "conversation_artifacts_version_positive" CHECK ("jian"."conversation_artifacts"."version" >= 1),
	CONSTRAINT "conversation_artifacts_visibility_token" CHECK (("jian"."conversation_artifacts"."visibility" = 'private' AND "jian"."conversation_artifacts"."public_token" IS NULL) OR ("jian"."conversation_artifacts"."visibility" = 'public' AND "jian"."conversation_artifacts"."public_token" IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE "jian"."conversation_artifact_versions" ADD CONSTRAINT "conversation_artifact_versions_artifact_id_conversation_artifacts_id_fk" FOREIGN KEY ("artifact_id") REFERENCES "jian"."conversation_artifacts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jian"."conversation_artifacts" ADD CONSTRAINT "conversation_artifacts_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "jian"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jian"."conversation_artifacts" ADD CONSTRAINT "conversation_artifacts_tenant_id_agent_id_conversation_id_conversations_tenant_id_agent_id_id_fk" FOREIGN KEY ("tenant_id","agent_id","conversation_id") REFERENCES "jian"."conversations"("tenant_id","agent_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "conversation_artifacts_conversation_updated" ON "jian"."conversation_artifacts" USING btree ("tenant_id","agent_id","conversation_id","updated_at");--> statement-breakpoint
CREATE UNIQUE INDEX "conversation_artifacts_public_token" ON "jian"."conversation_artifacts" USING btree ("public_token") WHERE "jian"."conversation_artifacts"."public_token" IS NOT NULL;