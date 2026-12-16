CREATE TYPE "jian"."default_field" AS ENUM('conversationModel', 'webSearchProvider', 'audioAccountId', 'liveVoice', 'speech', 'imageGenerationModel');--> statement-breakpoint
CREATE TYPE "jian"."default_search_provider" AS ENUM('tavily', 'brave');--> statement-breakpoint
CREATE TYPE "jian"."gateway_change_action" AS ENUM('created', 'updated', 'deleted');--> statement-breakpoint
CREATE TYPE "jian"."gateway_change_resource" AS ENUM('agents', 'providers', 'defaults');--> statement-breakpoint
CREATE TABLE "jian"."default_selections" (
	"tenant_id" text NOT NULL,
	"agent_id" uuid,
	"field" "jian"."default_field" NOT NULL,
	"account_id" uuid,
	"provider" "jian"."provider_kind",
	"model_id" text,
	"search_provider" "jian"."default_search_provider",
	"voice_id" text,
	"language" text,
	"voice_disabled" boolean DEFAULT false NOT NULL,
	CONSTRAINT "default_selections_scope" UNIQUE NULLS NOT DISTINCT("tenant_id","agent_id","field")
);
--> statement-breakpoint
CREATE TABLE "jian"."gateway_change_events" (
	"tenant_id" text NOT NULL,
	"cursor" bigint NOT NULL,
	"resource" "jian"."gateway_change_resource" NOT NULL,
	"action" "jian"."gateway_change_action" NOT NULL,
	"resource_id" uuid,
	CONSTRAINT "gateway_change_events_tenant_id_cursor_pk" PRIMARY KEY("tenant_id","cursor")
);
--> statement-breakpoint
CREATE TABLE "jian"."gateway_event_cursors" (
	"tenant_id" text PRIMARY KEY NOT NULL,
	"cursor" bigint NOT NULL
);
--> statement-breakpoint
ALTER TABLE "jian"."default_selections" ADD CONSTRAINT "default_selections_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "jian"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jian"."gateway_change_events" ADD CONSTRAINT "gateway_change_events_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "jian"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jian"."gateway_event_cursors" ADD CONSTRAINT "gateway_event_cursors_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "jian"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jian"."agents" ADD CONSTRAINT "agents_tenant_id_unique" UNIQUE("tenant_id","id");